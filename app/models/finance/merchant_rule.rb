module Finance
  # "Remember my change": when someone recategorizes a transaction, later transactions
  # from the same merchant (and the same direction, money in or out) get that category
  # automatically. Rules belong to one account and are never shared.
  class MerchantRule < ActiveRecord::Base
    self.table_name = "finance_merchant_rules"

    belongs_to :user

    validates :merchant_key, presence: true, length: {maximum: 100}
    validate :category_is_known
    validates :income, inclusion: {in: [true, false]}

    # Saves the rule and applies it to this account's other Uncategorized transactions
    # from the same merchant. Returns the number of other transactions updated, or nil
    # when no rule could be made (no usable merchant name, category "Uncategorized", or a line that names no merchant).
    def self.remember!(user:, description:, amount:, category:)
      remember_batch!(user: user, description: description, amount: amount, category: category)&.fetch(:updated)
    end

    # Same as #remember!, returning {updated:, batch_id:}. With BILLIE_PCI_RULE_UNDO the sweep is one audited batch
    # (Ledger#undo_batch reverts it for rows unchanged since); otherwise batch_id is nil and the sweep is the legacy one.
    def self.remember_batch!(user:, description:, amount:, category:)
      key = Categorizer.merchant_key(description)
      return nil if key.nil? || category == Transaction::UNCATEGORIZED
      # A transfer, a check or a payment to a person shares its first words with every other one ("zelle to"):
      # the change stays with that transaction (docs/architecture/nlp-v2/ADR-004-feedback-scope.md).
      return nil if line_only?(description, amount)

      income = amount.to_d.positive?
      begin
        rule = find_or_initialize_by(user_id: user.id, merchant_key: key, income: income)
        rule.category = category
        rule.save!
      rescue ActiveRecord::RecordNotUnique
        retry
      end
      if PersonalPrecedence.rule_undo?
        Categorizer.apply_rule_to_uncategorized(user: user, key: key, income: income, category: category, audited: true)
      else
        {updated: Categorizer.apply_rule_to_uncategorized(user: user, key: key, income: income, category: category), batch_id: nil}
      end
    end

    # What saving this rule would file: {count:, ids: (up to 20)}; nil when no rule could be made. Writes nothing.
    def self.preview(user:, description:, amount:)
      key = Categorizer.merchant_key(description)
      return nil if key.nil? || line_only?(description, amount)
      Categorizer.preview_rule_matches(user: user, key: key, income: amount.to_d.positive?)
    end

    def self.line_only?(description, amount)
      reading = Nlp::Classify.shared.classify(description: description.to_s, amount_minor: amount.to_d.positive? ? 1 : -1)
      reading["correctionScope"] == "transaction"
    end

    private

    def category_is_known
      # Any category at any depth; never the Uncategorized placeholder.
      known = category.present? && category != Transaction::UNCATEGORIZED && user_id && Category.valid_for?(user_id, category)
      errors.add(:category, :inclusion) unless known
    end
  end
end
