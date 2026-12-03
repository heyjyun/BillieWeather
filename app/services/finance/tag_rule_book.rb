module Finance
  module TagRuleBook
    module_function

    def read(user)
      {tag_rules: user.finance_tag_rules.includes(:tag, :bank_account, :project).order(:id).map { |rule| row(rule) },
       tags: choices(user.finance_tags), accounts: choices(user.finance_bank_accounts, :display_name),
       projects: choices(user.finance_projects), categories: Category.for_user(user).order(:name).pluck(:name) - [Transaction::UNCATEGORIZED]}
    end

    # A merged duplicate inherits explicit removals from both of the original rules.
    def move_category(user_id, from, into)
      source = TagRule.where(user_id: user_id, category: from)
      return source.destroy_all unless into
      source.find_each do |rule|
        twin = TagRule.find_by(user_id: user_id, category: into, tag_id: rule.tag_id, merchant_key: rule.merchant_key,
          bank_account_id: rule.bank_account_id, project_id: rule.project_id)
        if twin
          rule.suppressions.find_each do |suppression|
            TagRuleSuppression.find_or_create_by!(user_id: user_id, tag_rule_id: twin.id, transaction_id: suppression.transaction_id)
          end
          twin.update!(active: true) if rule.active? && !twin.active?
          rule.destroy!
        else
          rule.update_columns(category: into, updated_at: Time.current)
        end
      end
    end

    def choices(scope, label = :name)
      scope.order(:id).map { |item| {id: item.id.to_s, name: item.public_send(label)} }
    end

    def row(rule)
      {id: rule.id.to_s, tag_id: rule.tag_id.to_s, tag_name: rule.tag.name, merchant_key: rule.merchant_key, category: rule.category,
       bank_account_id: rule.bank_account_id&.to_s, bank_account_name: rule.bank_account&.display_name,
       project_id: rule.project_id&.to_s, project_name: rule.project&.name, active: rule.active, revision: rule.updated_at.utc.iso8601(6)}
    end
  end
end
