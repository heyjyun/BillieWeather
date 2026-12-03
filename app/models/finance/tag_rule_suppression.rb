module Finance
  # "This person explicitly removed a rule-added tag from this one transaction; don't silently re-add
  # it." One row per (rule, transaction) — Finance::MerchantRule's "an explicit choice always wins"
  # precedent, mirrored per *rule* instead of per merchant, so a different rule that also produces the
  # same tag is unaffected (tags are independent/multiple, never exclusive). Written by
  # Finance::TagRuleApplier.suppress!, consulted by Finance::TagRuleApplier.apply! before it re-adds
  # anything.
  class TagRuleSuppression < ActiveRecord::Base
    self.table_name = "finance_tag_rule_suppressions"

    belongs_to :user
    belongs_to :tag_rule, class_name: "Finance::TagRule"
    belongs_to :finance_transaction, class_name: "Finance::Transaction", foreign_key: :transaction_id

    before_validation { self.user_id ||= tag_rule&.user_id }

    def readonly? = persisted?
  end
end
