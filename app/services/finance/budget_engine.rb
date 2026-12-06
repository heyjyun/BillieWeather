require "bigdecimal"
require "date"

module Finance
  # Budgeting-method calculations (docs/architecture/budget-engine.md §4/§6). Deterministic, decimal-safe,
  # no I/O, no LLM involvement — System 0 in the BAIE layering. Ruby port of
  # packages/finance-core/src/budget/engine.ts, kept in lockstep by test/services/finance/budget_engine_test.rb
  # (mirrors packages/finance-core/test/budget.test.ts case by case).
  #
  # Unlike the TS engine, amounts here are BigDecimal in major currency units (dollars), matching
  # Finance::Budget#amount and Finance::Domain.budget_status — not integer minor units. This module has
  # no ActiveRecord dependency: every method takes plain hashes/structs so it can be unit-tested today
  # against synthetic data without the new budget-method tables (still blocked on db/schema.rb, see
  # docs/progress/BUDGET_ENGINE.md).
  module BudgetEngine
    module_function

    def sum(values)
      values.reduce(BigDecimal(0)) { |total, value| total + value }
    end

    # --- 6.1 Category-based / 6.2 Envelope (shared allocation shape) -------------------------------

    # allocation: {label:, planned:, actual:, kind: nil}
    def allocation_status(allocation, alert_percent = 90)
      base = Finance::Domain.budget_status(allocation.fetch(:actual), allocation.fetch(:planned), alert_percent)
      allocation.merge(
        remaining: base[:remaining],
        variance: allocation.fetch(:actual) - allocation.fetch(:planned),
        status: base[:level]
      )
    end

    # Category-based budgeting (6.1): per-category status plus totals. Parent/child double-counting is
    # the caller's responsibility (pick either the leaf allocations or a rolled-up parent, never both).
    def category_budget_summary(allocations, alert_percent = 90)
      statuses = allocations.map { |allocation| allocation_status(allocation, alert_percent) }
      total_planned = sum(allocations.map { |a| a.fetch(:planned) })
      total_actual = sum(allocations.map { |a| a.fetch(:actual) })
      {allocations: statuses, total_planned: total_planned, total_actual: total_actual, total_remaining: total_planned - total_actual}
    end

    # envelope: {label:, allocated:, spent:, rollover: 0}
    def envelope_status(envelope)
      available = envelope.fetch(:allocated) + envelope.fetch(:rollover, BigDecimal(0))
      remaining = available - envelope.fetch(:spent)
      envelope.merge(available: available, remaining: remaining, overspent: remaining.negative?)
    end

    # Moving money between envelopes is a reallocation, not a transfer: no transaction is created.
    def reallocate_envelopes(envelopes, from_label:, to_label:, amount:)
      envelopes.map do |envelope|
        case envelope.fetch(:label)
        when from_label then envelope.merge(allocated: envelope.fetch(:allocated) - amount)
        when to_label then envelope.merge(allocated: envelope.fetch(:allocated) + amount)
        else envelope
        end
      end
    end

    # --- 6.3 Percentage-based -----------------------------------------------------------------------

    # Percentage-based budgeting (6.3, e.g. 50/30/20): plans amounts from a funding base, distinct from
    # actual spending percentages, which the caller computes separately from real transactions.
    # allocations: [{label:, percent:}]
    def percentage_plan(funding_base, allocations)
      allocated_percent = sum(allocations.map { |a| a.fetch(:percent) })
      is_valid = allocated_percent <= 100 + BigDecimal("1e-9")
      # Largest-remainder split (Finance::BudgetMethods), so planned lines + unallocated equal the base.
      split = BudgetMethods.split_by_shares(BudgetMethods.cents(funding_base), allocations.map { |a| (a.fetch(:percent) * 100).round.to_i })
      resolved = allocations.each_with_index.map { |a, index| a.merge(planned: BudgetMethods.money(split[:lines][index])) }
      unallocated_percent = [BigDecimal(0), 100 - allocated_percent].max
      {
        funding_base: funding_base,
        allocations: resolved,
        allocated_percent: allocated_percent,
        unallocated_percent: unallocated_percent,
        unallocated: [BigDecimal(0), funding_base - BudgetMethods.money(split[:allocated])].max,
        valid: is_valid
      }
    end

    # --- 6.4 Zero-based -------------------------------------------------------------------------------

    # Zero-based budgeting (6.4): every unit of available funding gets a purpose. Savings and debt
    # repayment are valid allocations, not leftover spending money — never treated as "unspent and free".
    # allocations: [{label:, amount:, kind: "spending"|"savings"|"debt"}]
    def zero_based_summary(available, allocations)
      allocated = sum(allocations.map { |a| a.fetch(:amount) })
      by_kind = {"spending" => BigDecimal(0), "savings" => BigDecimal(0), "debt" => BigDecimal(0)}
      allocations.each { |a| by_kind[a.fetch(:kind)] += a.fetch(:amount) }
      {available: available, allocated: allocated, unallocated: available - allocated, by_kind: by_kind, fully_allocated: allocated == available}
    end

    # --- 6.5 Goal-based --------------------------------------------------------------------------------

    # Goal-based budgeting (6.5): remaining amount, and — only when a target date is given — the periodic
    # contribution needed to reach it. No date means no "required contribution"; never guess a cadence.
    # input: {target:, current:, as_of: Date, target_date: Date|nil, frequency: "weekly"|"monthly"}
    def goal_status(input)
      target = input.fetch(:target)
      current = input.fetch(:current)
      remaining = [BigDecimal(0), target - current].max
      achieved = current >= target && target.positive?
      progress_ratio = if target.positive?
        [BigDecimal(1), current / target].min
      else
        (current.positive? ? BigDecimal(1) : BigDecimal(0))
      end
      result = {target: target, current: current, remaining: remaining, achieved: achieved, progress_ratio: progress_ratio, target_date: input[:target_date]}
      target_date = input[:target_date]
      if target_date && !achieved
        days_left = [0, (target_date - input.fetch(:as_of)).to_i].max
        period_days = (input[:frequency] == "weekly") ? 7 : 30
        periods_remaining = [1, (days_left.to_f / period_days).ceil].max
        result[:periods_remaining] = periods_remaining
        result[:required_contribution] = (remaining / periods_remaining).ceil(2)
      end
      result
    end

    # Estimated completion date (6.5) at a given contribution pace. Nil when the pace can never get
    # there (non-positive contribution and the goal isn't already met) — never fabricate a date.
    def estimated_completion_date(remaining, contribution_per_period, period_days, as_of)
      return as_of if remaining <= 0
      return nil if contribution_per_period <= 0
      periods_needed = (remaining / contribution_per_period).ceil
      as_of + (periods_needed * period_days)
    end

    # --- 6.7 Revenue & expense (freelance / small business) --------------------------------------------

    # plan: {expected_revenue:, cost_of_goods:, fixed_operating_expenses:, variable_operating_expenses:,
    #        tax_reserve: 0, capital_expenditures: 0, financing_obligations: 0, owner_distributions: 0}
    def revenue_expense_summary(plan)
      expected_revenue = plan.fetch(:expected_revenue)
      gross_profit = expected_revenue - plan.fetch(:cost_of_goods)
      operating_expenses = plan.fetch(:fixed_operating_expenses) + plan.fetch(:variable_operating_expenses)
      operating_profit = gross_profit - operating_expenses
      operating_margin_percent = expected_revenue.nonzero? ? (operating_profit / expected_revenue * 100).round(2) : nil
      non_operating_outflows = sum([plan.fetch(:tax_reserve, BigDecimal(0)), plan.fetch(:capital_expenditures, BigDecimal(0)),
        plan.fetch(:financing_obligations, BigDecimal(0)), plan.fetch(:owner_distributions, BigDecimal(0))])
      {
        gross_profit: gross_profit,
        operating_expenses: operating_expenses,
        operating_profit: operating_profit,
        operating_margin_percent: operating_margin_percent,
        non_operating_outflows: non_operating_outflows,
        net_cash_impact: operating_profit - non_operating_outflows
      }
    end

    # --- Variance / forecast (Active Budget Dashboard §14, Variance Analysis view §15) ------------------

    # Planned vs. actual, plus a pace-based forecast for the rest of the period. `forecast_reliable` is
    # false at the very start of a period (elapsed ratio 0) — callers must show "insufficient data", not a number.
    def variance_analysis(planned:, actual:, period_elapsed_ratio:)
      variance = actual - planned
      variance_percent = planned.nonzero? ? (variance / planned * 100).round(2) : nil
      forecast_reliable = period_elapsed_ratio.positive?
      forecast_end_of_period = forecast_reliable ? (actual / period_elapsed_ratio).round(2) : actual
      {
        planned: planned,
        actual: actual,
        variance: variance,
        variance_percent: variance_percent,
        forecast_end_of_period: forecast_end_of_period,
        forecast_variance: forecast_end_of_period - planned,
        forecast_reliable: forecast_reliable
      }
    end
  end
end
