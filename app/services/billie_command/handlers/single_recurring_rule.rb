module BillieCommand
  module Handlers
    # One of the person's own recurring rules (周期记账), identified by name/merchant text or an id
    # ("rule_id" clarification answer). More than one candidate -> the person chooses; none -> a
    # clarification listing their rules. Never acts on a guess. Mirrors SingleTransaction.
    module SingleRecurringRule
      private

      def find_one(step)
        text = step.params["rule"]
        if text.present? && text.to_s.match?(/\A\d+\z/)
          rule = Finance::RecurringRule.where(user_id: user.id).find_by(id: text)
          return [rule, nil] if rule
        end
        candidates = matching_rules(text)
        return [candidates.first, nil] if candidates.one?
        code = candidates.empty? ? "recurring_rule_not_found" : "recurring_rule_ambiguous"
        [nil, clarification("rule", code, options: candidates.map { |rule| rule_option(rule) })]
      end

      def matching_rules(text)
        scope = Finance::RecurringRule.where(user_id: user.id)
        return scope.order(:next_on, :name).to_a if text.blank?
        like = "%#{ActiveRecord::Base.sanitize_sql_like(text.to_s.strip)}%"
        scope.where("name ILIKE :q OR template ->> 'merchant_name' ILIKE :q", q: like).order(:next_on, :name).to_a
      end

      def rule_option(rule)
        amount = rule.template.is_a?(Hash) ? rule.template["amount"] : nil
        {value: rule.id.to_s, label: rule.name, sub: rule.upcoming(1).first&.iso8601,
         amount: amount.present? ? money(BigDecimal(amount.to_s)) : nil}.compact
      end
    end
  end
end
