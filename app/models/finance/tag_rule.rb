module Finance
  # "Always tag future X as Y" — a persistent, explicitly-authorized standing rule, as opposed to
  # BillieCommand::Handlers::TagApply's default one-off bulk tag (which never creates one of these
  # unless the person explicitly says "always"; see that handler's header comment). A condition names
  # at least one of merchant/category/account/project; every condition present must match (AND, not
  # OR). Multiple tags for the same condition are multiple rows — the same "one row, not a list"
  # precedent Finance::MerchantRule already uses for merchant -> category.
  #
  # Deliberately NOT consulted inside Finance::Categorizer#categorize: a transaction's category is one
  # value decided at categorization time (System 0 -> learned knowledge -> AI), but tags are independent
  # and multiple, decided from the transaction's *final* fields (its booked category, account, project,
  # merchant) after it exists. Baking tag rules into #categorize would mean re-deriving tags every time
  # a category changes, from inside the one place that is only about choosing a category — a second,
  # unrelated concern. Instead Finance::TagRuleApplier runs as its own post-categorization step: after
  # import (Finance::StatementImporter.finish_import!) and whenever a rule is created, edited, or
  # reactivated (so it also catches every already-booked matching transaction right away, mirroring
  # Finance::MerchantRule.remember!'s own retroactive sweep).
  class TagRule < ActiveRecord::Base
    self.table_name = "finance_tag_rules"

    belongs_to :user
    belongs_to :tag, class_name: "Finance::Tag"
    belongs_to :bank_account, class_name: "Finance::BankAccount", optional: true
    belongs_to :project, class_name: "Finance::Project", optional: true
    has_many :suppressions, class_name: "Finance::TagRuleSuppression", dependent: :delete_all

    validates :merchant_key, length: {maximum: 100}, allow_nil: true
    validates :active, inclusion: {in: [true, false]}
    validate :condition_present
    validate :tag_belongs_to_user
    validate :bank_account_belongs_to_user
    validate :project_belongs_to_user
    validate :category_is_known, if: -> { category.present? }
    validate :not_a_duplicate

    scope :active, -> { where(active: true) }

    # Whether `transaction` satisfies this rule's condition (every present field matches). Used both by
    # Finance::TagRuleApplier's scan and to decide which rules a specific removed tag should suppress.
    def matches?(entry)
      return false if merchant_key && entry.merchant_key != merchant_key
      return false if category && entry.category != category
      return false if bank_account_id && entry.bank_account_id != bank_account_id
      return false if project_id && entry.project_id != project_id
      true
    end

    private

    def condition_present
      return if merchant_key.present? || category.present? || bank_account_id.present? || project_id.present?
      errors.add(:base, "must specify at least one of merchant, category, account, or project")
    end

    def tag_belongs_to_user
      return if tag_id.nil? || user_id.nil?
      errors.add(:tag, :invalid) unless Tag.exists?(id: tag_id, user_id: user_id)
    end

    def bank_account_belongs_to_user
      return if bank_account_id.nil? || user_id.nil?
      errors.add(:bank_account, :invalid) unless BankAccount.exists?(id: bank_account_id, user_id: user_id)
    end

    def project_belongs_to_user
      return if project_id.nil? || user_id.nil?
      errors.add(:project, :invalid) unless Project.exists?(id: project_id, user_id: user_id)
    end

    # Any category at any depth is fine (mirrors Finance::MerchantRule#category_is_known); only the
    # Uncategorized placeholder is refused as a condition — it describes "nothing decided yet", not a
    # stable thing to tag on.
    def category_is_known
      known = user_id && category != Transaction::UNCATEGORIZED && Category.valid_for?(user_id, category)
      errors.add(:category, :inclusion) unless known
    end

    def not_a_duplicate
      return if user_id.nil? || tag_id.nil?
      clash = self.class.where(user_id: user_id, tag_id: tag_id, merchant_key: merchant_key, category: category,
        bank_account_id: bank_account_id, project_id: project_id)
      clash = clash.where.not(id: id) if persisted?
      errors.add(:base, "an identical rule already exists") if clash.exists?
    end
  end
end
