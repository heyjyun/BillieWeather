module BillieCommand
  module Intelligence
    # "下个月餐饮预算减少10%" / "Reduce next month's restaurant budget by 10%": a relative budget change, parsed
    # deterministically (System 0/1). The percentage is applied on the server by Handlers::BudgetSet with
    # decimal arithmetic; nothing here computes money.
    module BudgetAdjustment
      BUDGET = /预算|預算|budget/i
      DECREASE = /减少|減少|降低|削减|削減|下调|下調|少|reduce|lower|cut|decrease|drop/i
      INCREASE = /增加|提高|上调|上調|多|raise|increase|bump/i
      PERCENT = /(\d{1,3})\s*(?:%|％|percent|个百分点)/i

      module_function

      # A budget.update step (billie-command/1.0 shape), or nil when the clause is not a relative budget change.
      def step(clause, category_hint: nil)
        text = clause.to_s
        return nil unless BUDGET.match?(text) && (match = text.match(PERCENT))
        direction = if DECREASE.match?(text) then "decrease"
        elsif INCREASE.match?(text) then "increase"
        end
        return nil unless direction
        {"intent" => "budget.update",
         "parameters" => {"change_percent" => match[1], "change_direction" => direction, "category" => category_hint}.compact,
         "missing_fields" => [], "ambiguities" => []}
      end
    end
  end
end
