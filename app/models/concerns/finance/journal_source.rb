module Finance
  # A model whose rows are posted to the Business journal (docs/architecture/journal-consistency.md).
  #
  # Every write to such a model that goes through Active Record leaves a durable marker for the owner's Business
  # book in the same database transaction (Accounting::Outbox), whether or not it runs callbacks:
  #
  #   save / create / update / destroy            after_save and after_destroy (inside the transaction)
  #   update_columns, update_column, delete       overridden below
  #   update_all, delete_all, delete_by,          overridden on the model's relation classes (TrackedRelation):
  #   insert_all(!), upsert_all, BulkInsert       one set-based INSERT ... SELECT per statement, no per-row work
  #
  # The journal is posted after the commit from the markers, never from the in-memory record. What is NOT seen
  # here: SQL sent through the connection (execute, exec_update) and rows changed by a foreign-key action. Such
  # a write calls Accounting::Outbox.mark itself; test/services/finance/accounting/journal_guard_test.rb lists
  # the existing ones, and the scheduled audit repairs anything that was missed.
  module JournalSource
    extend ActiveSupport::Concern

    # Columns that never change what is posted, per model. A write that touches only these leaves no marker.
    # Unlisted columns are tracked, so a new column is safe by default. For transactions the list is Task 01's
    # display-only classification (every new column must be classified there), minus the columns amount
    # resolution reads (entry_origin: Amounts::Facts treats user-entered rows differently).
    IGNORED_COLUMNS = {
      "Finance::Transaction" => (BillieFinanceSignal::TRANSACTION_DISPLAY_COLUMNS - %w[id original_amount original_currency settled_on entry_origin]).freeze,
      "Finance::BankAccount" => %w[updated_at created_at user_institution_id account_category_id category_auto_assigned sort_order].freeze
    }.freeze
    DEFAULT_IGNORED = %w[updated_at created_at].freeze

    def self.ignored_columns(model) = IGNORED_COLUMNS.fetch(model.name, DEFAULT_IGNORED)

    def self.relevant?(model, names) = (names.map(&:to_s) - ignored_columns(model)).any?

    # The sources whose posting depends on this record, beyond the record itself. `changes` are the saved
    # changes ({} for a destroy or a callback-free write, where the previous values are not known).
    def self.targets(record, changes)
      targets = [[record.class.name, record.id]]
      case record
      when ReceivablePayment
        # The income row a payment is matched to posts nothing of its own; the row it was matched to before does again.
        [record.ledger_transaction_id, *Array(changes["ledger_transaction_id"])].compact.each { |id| targets << ["Finance::Transaction", id] }
      when Settlement
        [record.source_transaction_id, *Array(changes["source_transaction_id"])].compact.each { |id| targets << ["Finance::Transaction", id] }
      end
      targets.uniq
    end

    # Journal sources that PostgreSQL itself deletes or rewrites when rows of a model are deleted (ON DELETE CASCADE
    # / SET NULL; journal_guard_test.rb lists every such key). They are marked BEFORE the delete, while the rows that
    # lead to them still exist: after it, nothing would say which links, payments or settlements were affected.
    # `ids` is a subquery selecting the ids being deleted. One set-based statement per dependent, never per row.
    DEPENDENTS = {
      "Finance::Transaction" => ->(ids) {
        [[TransactionLink, TransactionLink.unscoped.where(from_transaction_id: ids).or(TransactionLink.unscoped.where(to_transaction_id: ids))],
          [ReceivablePayment, ReceivablePayment.unscoped.where(ledger_transaction_id: ids)],
          [Settlement, Settlement.unscoped.where(id: SettlementAllocation.unscoped.where(transaction_id: ids).select(:settlement_id))]]
      },
      # Payments go with their invoice; an income row a payment was matched to posts on its own again.
      "Finance::ReceivableInvoice" => ->(ids) {
        payments = ReceivablePayment.unscoped.where(invoice_id: ids)
        [[ReceivablePayment, payments], [Transaction, Transaction.unscoped.where(id: payments.select(:ledger_transaction_id))]]
      },
      "Finance::ReceivablePayment" => ->(ids) { [[Transaction, Transaction.unscoped.where(id: ReceivablePayment.unscoped.where(id: ids).select(:ledger_transaction_id))]] },
      # The entries a settlement settles (and the row it came from) post on their own again once it is gone.
      "Finance::Settlement" => ->(ids) {
        [[Transaction, Transaction.unscoped.where(id: SettlementAllocation.unscoped.where(settlement_id: ids).select(:transaction_id))
          .or(Transaction.unscoped.where(id: Settlement.unscoped.where(id: ids).select(:source_transaction_id)))]]
      }
    }.freeze
    # Models whose rows name other sources (a payment its matched income row, a settlement its source row and
    # allocations): an update_all or update_columns may move that reference, and the sources it named before are
    # marked too. An invoice's currency states its payments.
    REFERENCING = %w[Finance::ReceivablePayment Finance::Settlement Finance::ReceivableInvoice].freeze

    # Marks `relation` (rows about to be deleted) and the sources the database changes with them. The dependents
    # are marked only when the rows themselves belong to a Business book, so a Personal owner pays nothing extra.
    def self.mark_deletion(model, relation)
      books = Accounting::Outbox.mark(model, relation)
      mark_dependents(model, relation) if books.any?
      books
    end

    def self.mark_dependents(model, rows)
      DEPENDENTS[model.name]&.call(rows.select(:id))&.each { |dependent, scope| Accounting::Outbox.mark(dependent, scope) }
    end

    # Lock the selected rows in primary-key order and use those exact ids through the write.
    # A row that starts matching the original predicate later belongs to a subsequent statement.
    def self.locked_rows(scope)
      key = scope.model.primary_key
      rows = scope.model.unscoped
      ids = rows.where(key => scope.reselect(scope.model.arel_table[key])).order(key).lock.pluck(key)
      rows.where(key => ids)
    end

    # Scope values are merged into each row by ActiveRecord::InsertAll.
    def self.insert_owners(scope, attributes)
      scoped_owner = scope.scope_for_create["user_id"]
      attributes.filter_map { |row| scoped_owner || row[:user_id] || row["user_id"] }.uniq
    end

    def self.assigns_owner?(updates)
      updates.is_a?(Hash) ? updates.keys.any? { |key| key.to_s == "user_id" } : updates.to_s.match?(/\buser_id\b/i)
    end

    # Reassigning a source or category can change the postings of its dependents
    # in both books. Normal product writes keep a row within its original owner.
    def self.with_owner_tracking(rows, updates)
      return yield unless assigns_owner?(updates)
      old_owners = rows.reorder(rows.model.primary_key).lock.pluck(:user_id).uniq
      result = yield
      (old_owners | rows.distinct.pluck(:user_id)).sort.each { |owner| Accounting::Outbox.mark_book(owner) }
      result
    end

    def self.write_scope(scope, rows)
      key = scope.model.primary_key
      scope.except(:limit, :offset).where(key => rows.select(key))
    end

    module CollectionWrites
      def update_all(updates) = scope.update_all(updates)
    end

    module TrackedRelation
      def update_all(updates)
        return super if @none || (updates.is_a?(Hash) && !JournalSource.relevant?(model, updates.keys))
        model.transaction do
          rows = JournalSource.locked_rows(self)
          if REFERENCING.include?(model.name)
            JournalSource.mark_deletion(model, rows)
          else
            Accounting::Outbox.mark(model, rows)
          end
          JournalSource.mark_rows_of_accounts(rows) if model == BankAccount && (!updates.is_a?(Hash) || updates.keys.map(&:to_s).include?("currency"))
          count = JournalSource.with_owner_tracking(rows, updates) do
            ActiveRecord::Relation.instance_method(:update_all).bind_call(JournalSource.write_scope(self, rows), updates)
          end
          JournalSource.mark_dependents(model, rows) if REFERENCING.include?(model.name)
          reset
          count
        end
      end

      def delete_all
        return super if @none
        model.transaction do
          rows = JournalSource.locked_rows(self)
          JournalSource.mark_deletion(model, rows)
          count = ActiveRecord::Relation.instance_method(:delete_all).bind_call(JournalSource.write_scope(self, rows))
          reset
          count
        end
      end

      def insert_all(attributes, **options) = journal_tracked_insert(attributes, options) { super }

      def insert_all!(attributes, **options) = journal_tracked_insert(attributes, options) { super }

      def upsert_all(attributes, **options) = journal_tracked_insert(attributes, options, upsert: true) { super }

      private

      def journal_tracked_insert(attributes, options, upsert: false)
        return yield if attributes.empty?
        model.transaction do
          result = yield
          owners = JournalSource.insert_owners(self, attributes)
          returning = options[:returning]
          if returning.is_a?(String) || !result.columns.include?(model.primary_key)
            # Raw SQL can alias an unrelated expression to id. Keep the result shape
            # the caller requested and reconcile the owners when ids are unavailable.
            owners.each { |owner| Accounting::Outbox.mark_book(owner) } if result.affected_rows.to_i.positive?
            next result
          end
          index = result.columns.index(model.primary_key)
          ids = result.rows.map { |row| row[index] }
          Accounting::Outbox.mark(model, ids, user_ids: owners.presence) if ids.any?
          JournalSource.mark_rows_of_accounts(model.unscoped.where(model.primary_key => ids)) if ids.any? && upsert && model == BankAccount
          if ids.any? && REFERENCING.include?(model.name)
            rows = model.unscoped.where(model.primary_key => ids)
            if upsert
              # Conflict targets can be UUIDs or compound keys. A book marker covers the
              # overwritten link as well as the current link without guessing the old id.
              rows.distinct.pluck(:user_id).each { |owner| Accounting::Outbox.mark_book(owner) }
            else
              JournalSource.mark_dependents(model, rows)
            end
          end
          result
        end
      end
    end

    def self.mark_rows_of_accounts(accounts)
      Accounting::Outbox.mark(Transaction, Transaction.unscoped.where(bank_account_id: accounts.unscope(:select, :order).select(:id)))
    end

    included do
      relation_delegate_class(ActiveRecord::Associations::CollectionProxy).prepend(CollectionWrites)
      after_save :mark_journal_sources
      before_destroy :mark_journal_dependents, prepend: true
      after_destroy :mark_journal_sources
      [ActiveRecord::Relation, ActiveRecord::AssociationRelation, ActiveRecord::DisableJoinsAssociationRelation].each do |kind|
        relation_delegate_class(kind).prepend(TrackedRelation)
      end
    end

    def update_columns(attributes)
      return super unless JournalSource.relevant?(self.class, attributes.keys)
      self.class.transaction do
        # The sources this row named before the write (a payment's previous income row, ...).
        if REFERENCING.include?(self.class.name)
          rows = JournalSource.locked_rows(self.class.unscoped.where(self.class.primary_key => id))
          JournalSource.mark_dependents(self.class, rows)
        end
        rows = self.class.unscoped.where(self.class.primary_key => id)
        result = JournalSource.with_owner_tracking(rows, attributes) { super }
        mark_journal_sources(columns: attributes.keys.map(&:to_s)) if result
        result
      end
    end

    def delete
      return super unless persisted?
      self.class.transaction do
        mark_journal_dependents
        mark_journal_sources(columns: [])
        super
      end
    end

    private

    # Before the row is deleted: the sources the database deletes or rewrites with it (DEPENDENTS).
    def mark_journal_dependents
      return unless DEPENDENTS.key?(self.class.name)
      JournalSource.mark_deletion(self.class, self.class.unscoped.where(user_id: user_id, self.class.primary_key => id))
    end

    # `columns`: given by the callback-free writes above; nil inside after_save / after_destroy, where the saved
    # changes say what was written (a save that changed nothing leaves no marker).
    def mark_journal_sources(columns: nil)
      changes = columns ? {} : saved_changes
      unless columns
        columns = changes.keys
        return if columns.empty? && !destroyed?
      end
      return if columns.any? && !destroyed? && !JournalSource.relevant?(self.class, columns)
      if (previous_owner = changes["user_id"]&.first) && previous_owner != user_id
        [previous_owner, user_id].sort.each { |owner| Accounting::Outbox.mark_book(owner) }
      end
      Accounting::Outbox.mark_sources(user_id, JournalSource.targets(self, changes))
      JournalSource.mark_dependents(self.class, self.class.unscoped.where(id: id)) if is_a?(ReceivableInvoice) && columns.include?("currency")
      # The currency of an account is part of the denomination of its rows.
      Accounting::Outbox.mark(Transaction, Transaction.unscoped.where(user_id: user_id, bank_account_id: id)) if is_a?(BankAccount) && columns.include?("currency")
    end
  end
end
