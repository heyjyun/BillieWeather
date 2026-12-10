module Finance
  module Accounting
    # Checks of a Business book's journal against its sources (docs/architecture/journal-consistency.md §6).
    #
    # The outbox makes the journal follow every write it sees. This module is what does not depend on a marker
    # having been written: it compares the whole book with its sources, so a write that left no marker (SQL sent
    # past Active Record, a foreign-key action, a restored backup, a defect) is found and repaired.
    module Consistency
      SAMPLE = 50

      module_function

      # Sources whose posting differs from what their facts require now: [[source type, id], ...]. A dry run of a
      # full reconciliation inside a savepoint that is rolled back, so nothing is written.
      def drift(book)
        found = []
        ActiveRecord::Base.transaction(requires_new: true) do
          found = reconcile(book)
          raise ActiveRecord::Rollback
        end
        found
      end

      # Reconciles the whole book and records what it had to repair. Returns {book_id:, drift: [[type, id], ...]}.
      # `revision`: the owner's data revision read BEFORE the audit (Finance::Materialization.revision), so an
      # unchanged revision later proves there is nothing new to audit.
      def audit(book, revision: nil)
        found = reconcile(book)
        now = Time.current
        state = JournalState.find_or_create_by!(book_id: book.id)
        attributes = {audited_at: now, audited_revision: revision, audits: state.audits + 1}
        if found.any?
          # Source types and ids only: never amounts, descriptions or names.
          attributes.merge!(drift_found: state.drift_found + found.size, last_drift_at: now,
            last_drift: {"count" => found.size, "sources" => found.first(SAMPLE)})
          Rails.logger.warn("Journal audit repaired #{found.size} sources of book #{book.id}: #{found.first(SAMPLE).map { |type, id| "#{type}##{id}" }.join(" ")}")
        end
        state.update!(attributes)
        {book_id: book.id, drift: found}
      rescue ActiveRecord::RecordNotUnique
        retry
      end

      # Audits the Business books that were audited longest ago. A book whose owner's data revision (Task 01's
      # change signal: every write to a finance table, whatever its path) has not moved since its last audit is
      # skipped without reading its ledger. Without the signal every book is audited in turn.
      def audit_due(limit: 20)
        books = Book.where(default_book: true, book_type: "business", archived_at: nil)
          .joins("LEFT JOIN finance_journal_states s ON s.book_id = finance_books.id")
          .order(Arel.sql("s.audited_at ASC NULLS FIRST, finance_books.id")).limit(limit).to_a
        books.filter_map do |book|
          revision = Materialization.revision(book.user_id)
          state = JournalState.find_by(book_id: book.id)
          if revision && state&.audited_revision == revision && !JournalDirtySource.where(book_id: book.id).exists?
            state.update!(audited_at: Time.current)
            next
          end
          Outbox.drain(book)
          audit(book, revision: revision)
        rescue => error
          Rails.logger.error("Journal audit of book #{book.id} stopped: #{error.class}")
          nil
        end
      end

      # The journal's live effects in a form two journals can be compared by: one element per posted,
      # non-reversal entry with its source, date and lines (ledger account by its stable key). Independent of
      # entry ids, versions and posting dates, which differ between an incremental history and a rebuild.
      def projection(book)
        entries = JournalEntry.posted.where(book_id: book.id).where.not(entry_type: "reversal").includes(lines: :ledger_account)
        entries.map do |entry|
          lines = entry.lines.map { |line| [line.ledger_account.system_key, line.native_currency, line.native_amount.to_s("F"), line.functional_amount.to_s("F")] }
          [entry.source_type, entry.source_id, entry.entry_type, entry.recognition_date.iso8601, entry.functional_currency, lines.sort]
        end.sort_by(&:to_json)
      end

      # The projection a journal built from nothing would have: every entry of the book is removed, the book is
      # reconciled, the result is read, and everything is rolled back.
      def rebuilt_projection(book)
        result = nil
        ActiveRecord::Base.transaction(requires_new: true) do
          ids = JournalEntry.where(book_id: book.id).select(:id)
          JournalLine.where(journal_entry_id: ids).delete_all
          JournalEntry.where(book_id: book.id).update_all(reverses_entry_id: nil)
          JournalEntry.where(book_id: book.id).delete_all
          PendingAccountingPost.where(book_id: book.id).delete_all
          AutomaticPosting.new(book).reconcile
          result = projection(book)
          raise ActiveRecord::Rollback
        end
        result
      end

      # Structural invariants of the stored journal, in SQL: {unbalanced: [entry ids], duplicate_effects:
      # [[source type, id, entry type]], reversal_mismatch: [entry ids], dead_sources: [entry ids]}. Empty lists when the journal is sound.
      def violations(book)
        connection = JournalEntry.connection
        id = Integer(book.id)
        unbalanced = connection.select_values(<<~SQL)
          SELECT e.id FROM finance_journal_entries e LEFT JOIN finance_journal_lines l ON l.journal_entry_id = e.id
          WHERE e.book_id = #{id} GROUP BY e.id HAVING COALESCE(SUM(l.functional_amount), 0) <> 0 OR COUNT(l.id) < 2
        SQL
        duplicates = connection.select_rows(<<~SQL)
          SELECT source_type, source_id, entry_type FROM finance_journal_entries
          WHERE book_id = #{id} AND status = 'posted' AND entry_type <> 'reversal' AND source_id IS NOT NULL
          GROUP BY source_type, source_id, entry_type HAVING COUNT(*) > 1
        SQL
        reversals = connection.select_values(<<~SQL)
          SELECT o.id FROM finance_journal_entries o LEFT JOIN finance_journal_entries r ON r.reverses_entry_id = o.id
          WHERE o.book_id = #{id} AND ((o.status = 'reversed') <> (r.id IS NOT NULL))
        SQL
        # A live posting whose source row is gone, in the trash, superseded, retired into a settlement, cancelled,
        # still pending, or settled (then the settlement carries the posting). Stated here from the lifecycle
        # columns alone, independently of the poster.
        dead = connection.select_values(<<~SQL)
          SELECT e.id FROM finance_journal_entries e LEFT JOIN finance_transactions t ON t.id = e.source_id
          WHERE e.book_id = #{id} AND e.status = 'posted' AND e.entry_type <> 'reversal' AND e.source_type = 'Finance::Transaction'
            AND (t.id IS NULL OR t.deleted_at IS NOT NULL OR t.superseded_by_id IS NOT NULL OR t.settled_into_id IS NOT NULL
                 OR t.bank_posting_status IN ('cancelled', 'pending') OR t.settlement_status <> 'not_required')
        SQL
        {unbalanced: unbalanced, duplicate_effects: duplicates, reversal_mismatch: reversals, dead_sources: dead}
      end

      # Runs a full reconciliation and returns the sources it changed.
      def reconcile(book)
        before = JournalEntry.where(book_id: book.id).maximum(:id).to_i
        AutomaticPosting.new(book).reconcile
        created = JournalEntry.where(book_id: book.id).where("finance_journal_entries.id > ?", before).includes(:reverses_entry)
        created.map { |entry| (entry.reverses_entry || entry).then { |source| [source.source_type, source.source_id] } }.uniq.sort_by { |type, id| [type.to_s, id.to_i] }
      end
    end
  end
end
