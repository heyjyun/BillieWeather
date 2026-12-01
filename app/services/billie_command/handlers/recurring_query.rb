module BillieCommand
  module Handlers
    # recurring.query: active recurring rules with their next dates (Finance::RecurringRule#upcoming).
    class RecurringQuery < Base
      def run(_step)
        rules = Finance::RecurringRule.where(user_id: user.id, paused: false).order(:next_on, :id).limit(20).to_a
        items = rules.map do |rule|
          amount = rule.template.is_a?(Hash) ? rule.template["amount"] : nil
          {label: rule.name, sub: rule.upcoming(1).first&.iso8601, amount: amount.present? ? money(BigDecimal(amount.to_s)) : nil, kind: rule.template.is_a?(Hash) ? rule.template["kind"] : nil}.compact
        end
        Outcome.new(card: {type: "list", metric: "recurring", count: items.size, items: items, url: url(:finance_recurring_rules)})
      rescue ArgumentError
        Outcome.new(card: {type: "list", metric: "recurring", count: 0, items: [], url: url(:finance_recurring_rules)})
      end
    end
  end
end
