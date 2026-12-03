module Finance
  class Tag < ActiveRecord::Base
    self.table_name = "finance_tags"
    include Dimension

    has_many :transaction_tags, class_name: "Finance::TransactionTag", dependent: :delete_all
    has_many :transactions, through: :transaction_tags, source: :finance_transaction
    # A tag is shared between transactions and accounts (spec §10) — not a second, duplicate concept.
    has_many :account_tags, class_name: "Finance::AccountTag", dependent: :delete_all
    has_many :bank_accounts, through: :account_tags
    # Standing "always apply this tag to..." rules (Finance::TagRule). DB-cascaded too
    # (db/migrate/20261203150000), but kept here as well so a single Tag#destroy! (not a bulk
    # Finance::DataDeletion delete_all) cleans them up through the normal AR callback path.
    has_many :tag_rules, class_name: "Finance::TagRule", dependent: :destroy

    def merge_into!(other)
      raise ArgumentError, "different tag owner" unless other.user_id == user_id
      return if id == other.id

      transaction do
        self.class.where(id: [id, other.id]).order(:id).lock.load
        [[AccountTag, :account_id], [TransactionTag, :transaction_id]].each do |model, column|
          source = model.where(user_id: user_id, tag_id: id)
          source.where(column => model.where(user_id: user_id, tag_id: other.id).select(column)).delete_all
          source.update_all(tag_id: other.id)
        end
        tag_rules.each do |rule|
          conditions = rule.attributes.slice("merchant_key", "category", "bank_account_id", "project_id")
          existing = other.tag_rules.find_by(conditions)
          if existing
            existing.update!(active: true) if rule.active? && !existing.active?
            rule.suppressions.where(transaction_id: existing.suppressions.select(:transaction_id)).delete_all
            rule.suppressions.update_all(tag_rule_id: existing.id)
            rule.destroy!
          else
            rule.update!(tag: other)
          end
        end
        tag_rules.reset
        destroy!
      end
    end

    def self.find_or_create_for(user:, name:)
      clean = name.to_s.squish
      return nil if clean.blank?
      found = where(user_id: user.id, name: clean).first || where(user_id: user.id).where("lower(name) = ?", clean.downcase).first
      found || create!(user_id: user.id, name: clean)
    end
  end
end
