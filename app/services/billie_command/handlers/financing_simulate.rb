module BillieCommand
  module Handlers
    # financing.simulate: the Financing Engine's level-payment schedule (Finance::Financing::Amortization) for a stated
    # principal, nominal annual rate and term. A simulation: nothing is saved and no account changes.
    class FinancingSimulate < Base
      include FixedAssetSupport

      PERIODS_PER_YEAR = {"monthly" => 12, "biweekly" => 26, "weekly" => 52, "quarterly" => 4, "annually" => 1}.freeze

      def run(step)
        frequency = step.params["frequency"].presence || "monthly"
        months = step.params["term_months"].to_i
        periods = [(months * PERIODS_PER_YEAR.fetch(frequency) / 12.0).round, 1].max
        currency = step.params["currency"].presence || base_currency
        result = Finance::Financing::Amortization.schedule(principal: step.params["principal"].to_s, annual_rate: step.params["annual_rate"].to_s,
          frequency: frequency, first_payment_on: today >> 1, periods: periods)
        raise Refused, "financing_#{result.reason || "incomplete"}" unless result.status == :ok
        schedule = result.value
        totals = schedule.totals
        items = [
          {label: t("simulation.payment.#{frequency}"), amount: money(schedule.scheduled_payment), currency: currency},
          {label: t("simulation.total_interest"), amount: money(totals.total_interest), currency: currency},
          {label: t("simulation.total_paid"), amount: money(totals.total_paid), currency: currency},
          {label: t("simulation.payoff_date"), sub: totals.payoff_date&.iso8601}
        ]
        Outcome.new(card: {type: "list", metric: t("simulation.title"), count: periods, items: items, status: "simulation",
                           url: own_path(:finance_financing, tool: "calculator", principal: step.params["principal"].to_s, rate: step.params["annual_rate"].to_s, term: months)})
      end
    end
  end
end
