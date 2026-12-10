module Finance
  # A category decides which income or expense account the entries filed under it (and under its descendants)
  # are posted to: the account of the tree's root, on the side of the root's kind. A change of the tree is
  # therefore a change of those entries' postings although no entry row changes. This concern leaves outbox
  # markers for the entries of the affected subtree, in the transaction that changes the tree
  # (docs/architecture/journal-consistency.md §4). Included in Finance::Category.
  #
  # The income roots also decide the income account of every receivable invoice (ChartOfAccounts#invoice_income:
  # the root with the default income key, else the first income root by sort order), so a change of an income
  # root's key, kind, parent or order, or an income root created or removed, marks the owner's invoices.
  #
  # A direct rename marks entries matching the old and the new labels.
  module JournalDimension
    extend ActiveSupport::Concern

    COLUMNS = %w[user_id parent_id category_kind name].freeze
    INVOICE_COLUMNS = %w[system_key category_kind parent_id sort_order].freeze

    def self.relevant?(names) = (names.map(&:to_s) & COLUMNS).any?

    def self.invoice_relevant?(names) = (names.map(&:to_s) & INVOICE_COLUMNS).any?

    # Entries of every owner filed under the given categories or their descendants. `categories` is SQL that
    # selects category ids. UNION (not UNION ALL) ends the recursion even on a damaged, cyclic tree. Names are
    # compared ignoring case, as CategoryTree resolves them.
    def self.mark_subtrees(categories, user_ids: nil)
      names = <<~SQL
        WITH RECURSIVE subtree AS (
          SELECT id, user_id, name FROM finance_categories WHERE id IN (#{categories})
          UNION
          SELECT c.id, c.user_id, c.name FROM finance_categories c JOIN subtree s ON c.parent_id = s.id
        ) SELECT user_id, lower(name) FROM subtree
      SQL
      Accounting::Outbox.mark(Transaction, Transaction.unscoped.where("(finance_transactions.user_id, lower(finance_transactions.category)) IN (#{names})"), user_ids: user_ids)
    end

    # Every receivable invoice of the owners selected by `owners` (SQL selecting user ids, or an id list).
    def self.mark_invoices(owners, user_ids: nil)
      Accounting::Outbox.mark(ReceivableInvoice, ReceivableInvoice.unscoped.where(user_id: owners), user_ids: user_ids)
    end

    module TrackedRelation
      def update_all(updates)
        names = updates.is_a?(Hash) ? updates.keys : nil
        subtree = @none ? false : (names.nil? || JournalDimension.relevant?(names))
        invoices = @none ? false : (names.nil? || JournalDimension.invoice_relevant?(names))
        return super unless subtree || invoices
        model.transaction do
          rows = JournalSource.locked_rows(self)
          ids = rows.select(:id).to_sql
          JournalDimension.mark_subtrees(ids) if subtree
          JournalDimension.mark_invoices(rows.select(:user_id)) if invoices
          count = JournalSource.with_owner_tracking(rows, updates) do
            ActiveRecord::Relation.instance_method(:update_all).bind_call(JournalSource.write_scope(self, rows), updates)
          end
          JournalDimension.mark_subtrees(ids) if subtree && (names.nil? || names.map(&:to_s).include?("name"))
          reset
          count
        end
      end

      def delete_all
        return super if @none
        model.transaction do
          rows = JournalSource.locked_rows(self)
          JournalDimension.mark_subtrees(rows.select(:id).to_sql)
          JournalDimension.mark_invoices(rows.where(category_kind: "income").select(:user_id))
          count = ActiveRecord::Relation.instance_method(:delete_all).bind_call(JournalSource.write_scope(self, rows))
          reset
          count
        end
      end

      def insert_all(attributes, **options) = journal_dimension_insert(attributes, options) { super }

      def insert_all!(attributes, **options) = journal_dimension_insert(attributes, options) { super }

      def upsert_all(attributes, **options)
        model.transaction do
          result = super
          owners = JournalSource.insert_owners(self, attributes)
          owners.each { |owner| Accounting::Outbox.mark_book(owner) }
          result
        end
      end

      private

      def journal_dimension_insert(attributes, options)
        return yield if attributes.empty?
        model.transaction do
          result = yield
          owners = JournalSource.insert_owners(self, attributes)
          if !options[:returning].is_a?(String) && (index = result.columns.index(model.primary_key))
            ids = result.rows.map { |row| row[index] }
            rows = model.unscoped.where(model.primary_key => ids)
            JournalDimension.mark_subtrees(rows.select(:id).to_sql, user_ids: owners) if ids.any?
            JournalDimension.mark_invoices(rows.where(category_kind: "income", parent_id: nil).select(:user_id), user_ids: owners) if ids.any?
          elsif result.affected_rows.to_i.positive?
            owners.each { |owner| Accounting::Outbox.mark_book(owner) }
          end
          result
        end
      end
    end

    included do
      relation_delegate_class(ActiveRecord::Associations::CollectionProxy).prepend(JournalSource::CollectionWrites)
      after_update :mark_reassigned_books, if: :saved_change_to_user_id?
      before_update :mark_journal_subtree, if: :will_save_change_to_name?
      after_save :mark_journal_subtree, if: -> { JournalDimension.relevant?(saved_changes.keys) }
      after_save :mark_journal_invoices, if: -> { income_side? && (previously_new_record? || JournalDimension.invoice_relevant?(saved_changes.keys)) }
      before_destroy :mark_journal_subtree
      before_destroy :mark_journal_invoices, if: :income_side?
      [ActiveRecord::Relation, ActiveRecord::AssociationRelation, ActiveRecord::DisableJoinsAssociationRelation].each do |kind|
        relation_delegate_class(kind).prepend(TrackedRelation)
      end
    end

    def update_columns(attributes)
      subtree = JournalDimension.relevant?(attributes.keys)
      invoices = JournalDimension.invoice_relevant?(attributes.keys)
      return super unless subtree || invoices
      self.class.transaction do
        mark_journal_subtree if attributes.keys.map(&:to_s).include?("name")
        result = JournalSource.with_owner_tracking(self.class.unscoped.where(id: id), attributes) { super }
        mark_journal_subtree if subtree
        mark_journal_invoices if invoices
        result
      end
    end

    def delete
      return super unless persisted?
      self.class.transaction do
        mark_journal_subtree
        mark_journal_invoices if income_side?
        super
      end
    end

    private

    def mark_reassigned_books
      saved_change_to_user_id.sort.each { |owner| Accounting::Outbox.mark_book(owner) }
    end

    def mark_journal_subtree = JournalDimension.mark_subtrees(Integer(id).to_s, user_ids: [user_id])

    def mark_journal_invoices = JournalDimension.mark_invoices([user_id], user_ids: [user_id])

    def income_side? = [category_kind, category_kind_before_last_save, attribute_in_database(:category_kind)].include?("income")
  end
end
