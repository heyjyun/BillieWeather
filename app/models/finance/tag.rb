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

    def self.find_or_create_for(user:, name:)
      clean = name.to_s.squish
      return nil if clean.blank?
      found = where(user_id: user.id, name: clean).first || where(user_id: user.id).where("lower(name) = ?", clean.downcase).first
      found || create!(user_id: user.id, name: clean)
    end
  end
end
