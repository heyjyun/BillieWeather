module Finance
  # Rollover between budget periods (Budget spec §7, §6.2), the Ruby twin of
  # packages/finance-core/src/budget/rollover.ts (shared fixture packages/finance-core/fixtures/budget-rollover.json).
  # BigDecimal amounts in the budget's currency. Off unless the budget opts in; see rollover.ts for the rules.
  #
  # Policy (jsonb, snake_case or camelCase): {mode: none|surplus|deficit|both, surplus_cap, deficit_cap, per_line}
  # (caps in major units; *_minor caps from the TypeScript shape are accepted and divided by 100).
  module BudgetRollover
    MODES = Domain::BUDGET_ROLLOVER_MODES

    module_function

    def policy(input)
      raw = (input || {}).to_h.stringify_keys
      cap = ->(major, minor) {
        if !raw[major].nil? then BigDecimal(raw[major].to_s)
        elsif !raw[minor].nil? then BigDecimal(raw[minor].to_s) / 100
        end
      }
      {mode: (raw["mode"].presence || "none").to_s,
       surplus_cap: cap.call("surplus_cap", "surplusCapMinor"), deficit_cap: cap.call("deficit_cap", "deficitCapMinor"),
       per_line: ActiveModel::Type::Boolean.new.cast(raw["per_line"].nil? ? raw["perLine"] : raw["per_line"]) || false}
    rescue ArgumentError
      {mode: "invalid"}
    end

    def problems(input)
      value = policy(input)
      found = []
      found << "mode_invalid" unless MODES.include?(value[:mode])
      found << "cap_invalid" if [value[:surplus_cap], value[:deficit_cap]].compact.any?(&:negative?)
      found
    end

    def carry_of(remainder, value)
      if remainder.positive? && %w[surplus both].include?(value[:mode])
        value[:surplus_cap] ? [remainder, value[:surplus_cap]].min : remainder
      elsif remainder.negative? && %w[deficit both].include?(value[:mode])
        value[:deficit_cap] ? [remainder, -value[:deficit_cap]].max : remainder
      else
        0.to_d
      end
    end

    # period: {planned:, carried_in:, spent:, lines: [{label:, planned:, carried_in:, spent:}]}
    def compute(period, input)
      value = policy(input)
      remainder = period[:planned].to_d + period[:carried_in].to_d - period[:spent].to_d
      if value[:per_line] && period[:lines].present?
        lines = period[:lines].map do |line|
          line_remainder = line[:planned].to_d + line[:carried_in].to_d - line[:spent].to_d
          {label: line[:label], remainder: line_remainder, carry: carry_of(line_remainder, value)}
        end
        return {carry: lines.sum(0.to_d) { |line| line[:carry] }, remainder: remainder, lines: lines}
      end
      {carry: carry_of(remainder, value), remainder: remainder, lines: []}
    end

    def available_with_carry(planned, carry) = [planned.to_d + carry.to_d, 0.to_d].max

    def key(budget_id, closing_from) = "budget:#{budget_id}:rollover:#{closing_from}"
  end
end
