module OfficialAccountSync
  class Workflow
    MODES = %w[merge replace].freeze
    def initialize(actor)
      raise Refused, "Administrator access is required." unless actor&.developer?
      @actor = actor
      @environment = Archive.environment
    end

    def export(email, names)
      user = account(email)
      groups = Catalog.selection(names)
      User.transaction(isolation: :repeatable_read) do
        records = Dataset.new(user).snapshot(groups)
        blob = Archive.pack(email, records, source: @environment)
        OfficialAccountSyncRun.create!(source: @environment, destination: Archive.peer(@environment),
          account_email: email, account_id: user.id, actor_id: @actor.id, mode: "export", status: "exported",
          summary: records.transform_values(&:size))
        blob
      end
    end

    def preview(blob, mode)
      raise Refused, "Select a transfer mode." unless MODES.include?(mode)
      payload = Archive.unpack(blob, destination: @environment)
      user = account(payload.fetch("email"))
      incoming = payload.fetch("records")
      User.transaction(isolation: :repeatable_read) do
        store = Dataset.new(user)
        store.validate_incoming!(incoming)
        current = store.snapshot(Catalog.selection(incoming.keys))
        diff = changes(current, incoming, mode: mode)
        run = OfficialAccountSyncRun.new(id: SecureRandom.uuid, source: payload.fetch("source"), destination: @environment,
          account_email: user.email, account_id: user.id, actor_id: @actor.id, mode: mode, status: "preview",
          before_digest: Archive.digest(current), summary: summarize(diff))
        details = diff.flat_map do |group, operations|
          previous = index(group, current.fetch(group))
          operations.flat_map do |action, rows|
            rows.map do |row|
              key = row.values_at(*Catalog::TABLES.fetch(group).keys)
              old = previous[key]
              changed = (action == "update") ? row.keys.select { |field| old[field] != row[field] } : row.keys
              {group: group, action: action, key: key, fields: changed.to_h { |field| [field, [old&.fetch(field), (action == "delete") ? nil : row[field]]] }}
            end
          end
        end
        run.contents = {"incoming" => incoming, "details" => details}
        run.save!
        run
      end
    end

    def apply(run_id)
      journal_after(mutate(run_id, status: "preview") do |run, store|
        raise Refused, "Preview expired. Create a new preview." if run.created_at < 30.minutes.ago
        raise Refused, "Apply your own preview." unless run.actor_id == @actor.id
        incoming = run.contents.fetch("incoming")
        current_format!(incoming)
        before = store.snapshot(Catalog.selection(incoming.keys))
        check_digest!(before, run.before_digest)
        # The backup is encrypted and enlisted in the same durable transaction as every change.
        run.contents = {"backup" => before}
        run.save!
        result = apply_changes(store, before, incoming, mode: run.mode)
        # Raises, and so rolls the whole transfer back, when an entry's lifecycle would rest on settlements
        # that were neither transferred nor already here. A rollback restores a state that was already here.
        store.verify_settlement_facts!(before, incoming)
        run.update!(after_digest: Archive.digest(result), status: "applied", applied_at: Time.current)
      end)
    end

    def rollback(run_id)
      journal_after(mutate(run_id, status: "applied") do |run, store|
        backup = run.contents.fetch("backup")
        current_format!(backup)
        current = store.snapshot(Catalog.selection(backup.keys))
        check_digest!(current, run.after_digest)
        restored = apply_changes(store, current, backup, mode: "replace")
        check_digest!(restored, run.before_digest)
        run.update!(status: "rolled_back", rolled_back_at: Time.current, rollback_actor_id: @actor.id)
      end)
    end

    private

    # Datasets a Business journal entry is derived from (Finance::JournalSource).
    JOURNAL_SOURCES = %w[accounts transactions links settlements settlement_allocations payments].freeze

    # Rows are written in bulk, without model callbacks, so the transfer itself books nothing. Once it has committed,
    # the account's Business journal is reconciled from the ledger as it now stands, which posts only what the
    # lifecycle allows (multi-currency-ledger.md §6).
    def journal_after(run)
      if (run.summary.keys & JOURNAL_SOURCES).any?
        book = Finance::Book.find_by(user_id: run.account_id, default_book: true, book_type: "business", archived_at: nil)
        Finance::ReconcileBookJob.perform_later(book.id) if book
      end
      run
    end

    def account(email)
      raise Refused, "Select an official account." unless Archive::EMAILS.include?(email)
      User.find_by!(email: email)
    end

    def mutate(run_id, status:)
      User.transaction(isolation: :serializable) do
        run = OfficialAccountSyncRun.lock.find(run_id)
        unless run.status == status && run.destination == @environment && run.source == Archive.peer(@environment)
          raise Refused, "This operation is unavailable in the current environment or state."
        end
        user = account(run.account_email)
        user.lock!
        raise Refused, "Account identity has changed." unless run.account_id == user.id
        yield run, Dataset.new(user)
        run
      end
    end

    # A preview or backup stored by a release with a different field list (before PWA-023: transactions
    # without their lifecycle) is never completed with column defaults.
    def current_format!(groups)
      return if Catalog.current_rows?(groups)
      raise Refused, "This run was recorded in an older transfer format that does not carry every field of the current one " \
        "(for transactions: the pending, cancelled, reversed and settled states). It cannot be applied or rolled back. " \
        "Export the account again and create a new preview."
    end

    def check_digest!(data, digest)
      raise Refused, "The destination changed. Review a fresh preview before writing." unless Archive.digest(data) == digest
    end

    def index(name, rows)
      definition = Catalog::TABLES.fetch(name)
      indexed = rows.index_by { |row| row.values_at(*definition.keys) }
      raise Refused, "Business keys must be unique for each account." unless indexed.size == rows.size
      indexed
    end

    def changes(current, incoming, mode:)
      Catalog.selection(incoming.keys).to_h do |name|
        old = index(name, current.fetch(name))
        fresh = index(name, incoming.fetch(name))
        [name, {
          "create" => fresh.except(*old.keys).values,
          "update" => fresh.filter_map { |key, row| row if old.key?(key) && old[key] != row },
          "delete" => (mode == "replace") ? old.except(*fresh.keys).values : []
        }]
      end
    end

    def summarize(diff) = diff.transform_values { |operations| operations.transform_values(&:size) }

    def apply_changes(store, current, incoming, mode:)
      diff = changes(current, incoming, mode: mode)
      dependencies = Dataset.dependencies if diff.any? { |_, ops| ops.fetch("delete").any? }
      writes = diff.flat_map do |name, ops|
        ordered(name, ops.fetch("create") + ops.fetch("update")).map { |row| [name, row] }
      end
      removals = diff.reverse_each.flat_map do |name, ops|
        ordered(name, ops.fetch("delete")).reverse.map { |row| [name, row] }
      end
      # First repoint surviving children. If a destination-only row holds a unique key needed
      # by an insertion, remove its dependents safely and retry that insertion in a savepoint.
      while writes.any? || removals.any?
        previous_count = writes.size + removals.size
        writes = writes.select do |name, row|
          User.transaction(requires_new: true) { store.write!(name, row) }
          false
        rescue ActiveRecord::RecordNotUnique, Dataset::MissingReference
          true
        end
        removals = removals.select do |name, row|
          store.delete!(name, row, dependencies)
          false
        rescue Dataset::Referenced
          true
        end
        if writes.size + removals.size == previous_count
          raise Refused, "The destination has missing dependencies, conflicting business keys or dependent records. Review the selected datasets."
        end
      end
      result = store.snapshot(Catalog.selection(incoming.keys))
      raise Refused, "Transfer verification failed." if changes(result, incoming, mode: mode).values.any? { |ops| ops.values.any?(&:present?) }
      result
    end

    # Self-references (category parents, superseded transactions, statement rows retired into the entry
    # they settled, reversals and the entry they reverse, reversed settlements, duplicate receipts) must
    # be written parent first and removed child first.
    def ordered(name, rows)
      fields = Catalog::TABLES.fetch(name).references.select { |_, group| group == name }.keys
      return rows if fields.empty?
      pending = index(name, rows)
      result = []
      until pending.empty?
        ready = pending.reject { |_, row| fields.any? { |field| pending.key?(row[field]) } }
        raise Refused, "Cyclic business references cannot be transferred." if ready.empty?
        result.concat(ready.values)
        ready.each_key { |key| pending.delete(key) }
      end
      result
    end
  end
end
