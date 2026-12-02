module Finance
  module Financing
    # Early payoff: the same loan with and without extra principal.
    #
    # The baseline is Amortization.schedule with no extra payments; the scenario adds
    # `extra_recurring` and/or `extra_one_time` (same conventions as Amortization). The scheduled
    # payment stays the same in both, so extra principal shortens the term.
    #
    #   interest_saved = baseline interest - scenario interest
    #   periods_saved  = baseline periods - scenario periods
    #   penalty_cost   = prepayment_penalty_percent / 100 * prepaid principal (nil when no percent given)
    #   net_savings    = interest_saved - penalty_cost
    class EarlyPayoff
      Comparison = Data.define(:baseline, :scenario, :interest_saved, :periods_saved, :baseline_payoff_date,
                               :new_payoff_date, :prepaid_principal, :penalty_cost, :net_savings)

      def self.compare(principal:, annual_rate:, frequency:, first_payment_on:, periods: nil, payment: nil,
                       extra_recurring: 0, extra_one_time: {}, prepayment_penalty_percent: nil,
                       interest_only_periods: 0, balloon: 0)
        loan = { principal:, annual_rate:, frequency:, first_payment_on:, periods:, payment:,
                 interest_only_periods:, balloon: }
        baseline = Amortization.schedule(**loan)
        return baseline unless baseline.ok?

        scenario = Amortization.schedule(**loan, extra_recurring:, extra_one_time:, prepayment_penalty_percent:)
        return scenario unless scenario.ok?

        base_totals = baseline.value.totals
        new_totals = scenario.value.totals
        interest_saved = base_totals.total_interest - new_totals.total_interest
        penalty = new_totals.prepayment_penalty
        Result.ok(Comparison.new(
          baseline: baseline.value, scenario: scenario.value,
          interest_saved: interest_saved,
          periods_saved: base_totals.periods_used - new_totals.periods_used,
          baseline_payoff_date: base_totals.payoff_date, new_payoff_date: new_totals.payoff_date,
          prepaid_principal: new_totals.total_extra_principal,
          penalty_cost: penalty,
          net_savings: interest_saved - (penalty || Decimals.zero)
        ))
      end
    end
  end
end
