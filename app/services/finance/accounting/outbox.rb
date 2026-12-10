module Finance
  module Accounting
    # The durable link between a ledger write and the Business journal (docs/architecture/journal-consistency.md).
    #
    # A writer records "this source changed" as a row of finance_journal_dirty_sources inside its own database
    # transaction: the change and the marker commit together or not at all. Posting happens afterwards (#drain),
    # reads the committed facts again, and removes a marker only after the journal agrees with its source. A
    # process that dies between the commit and the posting, a refused job, a deadlock or a bug in the poster
    # therefore leaves a marker, and the next drain of the book (the next write, or the scheduled sweep) does the
    # work.
    #
    # Writers only INSERT, one statement for any number of rows, and only for owners whose default book is a
    # Business book. Inserting a marker does not lock an existing marker. Source writers share a book-mode lock;
    # activating a Business book takes its exclusive counterpart.
    module Outbox
      BOOK = "Finance::Book"
      BUSINESS = "b.default_book AND b.book_type = 'business' AND b.archived_at IS NULL"
      TABLE = "finance_journal_dirty_sources"
      BATCH = 500
      # Minutes to wait after the n-th failure of a marker. It is never dropped: the journal stays wrong until
      # the source or the code is fixed, and `rake finance:accounting:status` shows it.
      BACKOFF = [1, 5, 30, 120, 720, 1440].freeze
      RETRIES = 3

      module_function

      # Marks rows of one journal source model. `target` is a relation of that model (set-based: the rows are
      # never loaded) or ids. Call it inside the transaction that changes the rows; for a relation whose WHERE
      # clause the change itself alters, or for a delete, call it BEFORE the change.
      # `user_ids`: the owners, when the caller knows them; lets an owner without a Business book cost one
      # indexed lookup instead of a scan of the relation.
      def mark(model, target, user_ids: nil)
        raise ArgumentError, "#{model} is not a journal source" unless AutomaticPosting::SOURCES.key?(model.name)
        relation = target.is_a?(ActiveRecord::Relation) ? target : model.unscoped.where(model.primary_key => Array(target))
        user_ids ||= Array(relation.where_values_hash["user_id"]).compact.presence
        owners = user_ids || relation.except(:order).distinct.pluck(:user_id)
        lock_book_modes(owners)
        return [] if owners.empty? || (user_ids && business_book_ids(user_ids).empty?)
        table = model.arel_table
        rows = relation.unscope(:select, :includes, :preload, :eager_load).select(table[model.primary_key].as("id"), table[:user_id].as("user_id")).to_sql
        insert(model, <<~SQL)
          SELECT b.id, #{model.connection.quote(model.name)}, s.id
          FROM (#{rows}) s JOIN finance_books b ON b.user_id = s.user_id AND #{BUSINESS}
        SQL
      end

      # Marks a few named sources of one owner: [["Finance::Transaction", 7], ...]. One statement.
      def mark_sources(user_id, pairs)
        pairs = pairs.select { |type, id| id }.uniq
        return [] if pairs.empty?
        pairs.each { |type, _| raise ArgumentError, "#{type} is not a journal source" unless type == BOOK || AutomaticPosting::SOURCES.key?(type) }
        lock_book_modes([user_id])
        connection = JournalDirtySource.connection
        types = pairs.map { |type, _| connection.quote(type) }.join(", ")
        ids = pairs.map { |_, id| Integer(id) }.join(", ")
        insert(JournalDirtySource, <<~SQL)
          SELECT b.id, s.source_type, s.source_id
          FROM finance_books b CROSS JOIN unnest(ARRAY[#{types}]::text[], ARRAY[#{ids}]::bigint[]) AS s(source_type, source_id)
          WHERE b.user_id = #{Integer(user_id)} AND #{BUSINESS}
        SQL
      end

      # Everything of the owner's Business book is compared with its sources again (book switched to Business,
      # a change that alters how every source posts).
      def mark_book(user_id)
        lock_book_modes([user_id])
        insert(JournalDirtySource, "SELECT b.id, #{JournalDirtySource.connection.quote(BOOK)}, b.id FROM finance_books b WHERE b.user_id = #{Integer(user_id)} AND #{BUSINESS}")
      end

      # Posts what the book's due markers ask for, oldest source date first, and removes each marker once its
      # source is posted. Idempotent: a marker processed twice, or by two drains at once, changes nothing the
      # second time (AutomaticPosting compares the source fingerprint under the book lock).
      # Returns {processed:, failed:}.
      def drain(book, max: 20_000)
        posting = AutomaticPosting.new(book)
        stats = {processed: 0, failed: 0}
        while stats[:processed] + stats[:failed] < max
          rows = JournalDirtySource.uncached { JournalDirtySource.where(book_id: book.id).due.order(:id).limit(BATCH).pluck(:id, :source_type, :source_id) }
          break if rows.empty?
          groups = rows.each_with_object({}) { |(id, type, source_id), map| (map[[type, source_id]] ||= []) << id }
          if groups.key?([BOOK, book.id])
            # One reconciliation reads every source after all of these markers were committed.
            attempt(rows.map(&:first), stats) { posting.reconcile }
          else
            ordered(book, groups.keys).each { |type, source_id| attempt(groups.fetch([type, source_id]), stats) { posting.refresh(type, source_id) } }
          end
        end
        stats
      end

      # The scheduled safety net (`rake finance:accounting:sweep`): drains every Business book that has due
      # markers, drops markers of books that are no longer Business books (switching back reconciles the whole
      # book), and audits up to `audit` books (Consistency.audit_due). Returns counts only.
      def sweep(limit: 200, audit: 0)
        business = Book.where(default_book: true, book_type: "business", archived_at: nil)
        dropped = JournalDirtySource.where.not(book_id: business.select(:id)).delete_all
        books = business.where(id: JournalDirtySource.due.select(:book_id)).order(:id).limit(limit).to_a
        totals = books.each_with_object({processed: 0, failed: 0}) do |book, sum|
          drain(book).each { |key, value| sum[key] += value }
        rescue => error
          # One book never stops the others; its markers are still there for the next run.
          Rails.logger.error("Journal sweep of book #{book.id} stopped: #{error.class}")
          sum[:failed] += 1
        end
        audits = audit.to_i.positive? ? Consistency.audit_due(limit: audit.to_i) : []
        totals.merge(books: books.size, dropped: dropped, audited: audits.size, drift: audits.sum { |result| result[:drift].size })
      end

      def status
        waiting = JournalDirtySource.group(:book_id).count
        failing = JournalDirtySource.where("attempts > 0").group(:book_id, :source_type, :last_error).count
        {waiting_markers: waiting.values.sum, books_waiting: waiting.size, oldest_marker_at: JournalDirtySource.minimum(:created_at),
         failing: failing.map { |(book_id, type, error), count| {book_id: book_id, source_type: type, error: error, markers: count} },
         pending_rates: PendingAccountingPost.count,
         audited_books: JournalState.where.not(audited_at: nil).count, oldest_audit_at: JournalState.minimum(:audited_at),
         books_with_drift_found: JournalState.where("drift_found > 0").count}
      end

      # ---- internals ------------------------------------------------------------------------------------------

      # A writer that observes Personal must commit before a concurrent promotion can
      # reconcile that owner. Shared locks allow concurrent source writes. The book
      # takes the exclusive counterpart before enabling its Business journal.
      def lock_book_modes(user_ids, exclusive: false)
        ids = user_ids.map { |id| Integer(id) }.uniq.sort
        return if ids.empty?
        function = exclusive ? "pg_advisory_xact_lock" : "pg_advisory_xact_lock_shared"
        JournalDirtySource.connection.execute(<<~SQL)
          SELECT #{function}(hashtextextended('finance:journal-mode:' || owner_id::text, 0))
          FROM unnest(ARRAY[#{ids.join(",")}]::bigint[]) AS owners(owner_id) ORDER BY owner_id
        SQL
      end

      def business_book_ids(user_ids)
        Book.uncached { Book.where(user_id: user_ids, default_book: true, book_type: "business", archived_at: nil).pluck(:id) }
      end

      # One INSERT; returns the books that received markers and arranges their drain after the commit.
      def insert(model, select)
        books = model.connection.select_values(<<~SQL, "Journal Outbox Mark")
          WITH marked AS (INSERT INTO #{TABLE} (book_id, source_type, source_id) #{select} RETURNING book_id)
          SELECT DISTINCT book_id FROM marked
        SQL
        schedule(books)
        books
      end

      # The drain runs after the outermost transaction commits (at once when there is none). Losing it is safe:
      # the markers are committed.
      def schedule(book_ids)
        return if book_ids.empty?
        transaction = ActiveRecord::Base.current_transaction
        return book_ids.each { |id| deliver(id) } unless transaction.open?
        pending = (ActiveSupport::IsolatedExecutionState[:finance_journal_outbox] ||= {})
        pending.clear if pending.size > 64 # keys of transactions whose callbacks never ran
        key = transaction.uuid
        unless pending.key?(key)
          pending[key] = Set.new
          transaction.after_commit { (pending.delete(key) || []).each { |id| deliver(id) } }
          transaction.after_rollback { pending.delete(key) }
        end
        pending[key].merge(book_ids)
      end

      # Never raises: the writer's change is already committed, and failing its request could make a client
      # repeat a payment (A03-A15-01). NotImplementedError is a ScriptError, not a StandardError.
      def deliver(book_id)
        AccountingPostJob.perform_later(book_id)
      rescue StandardError, ScriptError => error
        Rails.logger.error("Journal drain of book #{book_id} deferred to the sweep: #{error.class}")
      end

      # Oldest recognition date first, like a full reconciliation, so that positions are built in date order.
      def ordered(book, keys)
        dates = {}
        keys.group_by(&:first).each do |type, list|
          model, = AutomaticPosting::SOURCES[type]
          next unless model
          field = AutomaticPosting::SOURCE_DATES.fetch(model)
          model.where(user_id: book.user_id, id: list.map(&:last)).pluck(:id, field, :created_at).each do |id, date, created|
            dates[[type, id]] = date&.to_date || created.to_date
          end
        end
        order = AutomaticPosting::SOURCES.keys
        keys.sort_by { |type, id| [dates[[type, id]] || Date.new(1), order.index(type) || order.size, id] }
      end

      def attempt(ids, stats)
        tries = 0
        begin
          yield
          JournalDirtySource.where(id: ids).delete_all
          stats[:processed] += 1
        rescue ActiveRecord::Deadlocked, ActiveRecord::LockWaitTimeout => error
          tries += 1
          if tries < RETRIES
            sleep(0.05 * tries)
            retry
          end
          failed(ids, error, stats)
        rescue => error
          failed(ids, error, stats)
        end
      end

      def failed(ids, error, stats)
        stats[:failed] += 1
        attempts = JournalDirtySource.where(id: ids).maximum(:attempts).to_i + 1
        wait = BACKOFF[[attempts, BACKOFF.size].min - 1].minutes
        JournalDirtySource.where(id: ids).update_all(attempts: attempts, retry_at: Time.current + wait, last_error: error.class.name.first(120))
        Rails.logger.error("Journal source could not be posted (attempt #{attempts}): #{error.class}")
      end
    end
  end
end
