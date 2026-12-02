module Finance
  module Financing
    # Affordability scenario for a proposed monthly payment. Informational only: it returns ratios
    # and remaining cash, never an approve/decline verdict.
    #
    #   debt_service_ratio_before = monthly_obligations / monthly_income
    #   debt_service_ratio_after  = (monthly_obligations + proposed_payment) / monthly_income
    #   remaining_monthly_cash    = income - obligations - proposed_payment - essential expenses (when given)
    #
    # `band` labels the after-ratio with widely cited rules of thumb. They are conventions for
    # orientation, not lending criteria or advice:
    #   <= MODERATE_RATIO_CONVENTION (0.36, the "28/36" guideline)            -> :low
    #   <= HIGH_RATIO_CONVENTION     (0.43, a commonly cited DTI reference)   -> :moderate
    #   >  HIGH_RATIO_CONVENTION                                              -> :high
    # Ratios are rounded half-up to Decimals::RATIO_SCALE decimals; money is not rounded beyond the input.
    class Affordability
      MODERATE_RATIO_CONVENTION = BigDecimal("0.36")
      HIGH_RATIO_CONVENTION = BigDecimal("0.43")

      Assessment = Data.define(:debt_service_ratio_before, :debt_service_ratio_after, :remaining_monthly_cash,
                               :band, :assumptions)

      def self.assess(monthly_income:, monthly_obligations:, proposed_payment:, monthly_essential_expenses: nil)
        missing = Decimals.missing(monthly_income:, monthly_obligations:, proposed_payment:)
        return Result.incomplete(missing) if missing.any?

        income = Decimals.parse(monthly_income)
        obligations = Decimals.parse(monthly_obligations)
        payment = Decimals.parse(proposed_payment)
        essentials = Decimals.parse(monthly_essential_expenses)
        return Result.unsupported(:non_positive_income) unless income.positive?
        return Result.unsupported(:negative_amount) if [ obligations, payment, essentials ].compact.any?(&:negative?)

        after = Decimals.ratio(Decimals.div(obligations + payment, income))
        assumptions = [ :scenario_not_credit_decision, :income_basis_as_provided, :band_is_convention_not_advice ]
        assumptions << :essential_expenses_not_provided if essentials.nil?
        Result.ok(Assessment.new(
          debt_service_ratio_before: Decimals.ratio(Decimals.div(obligations, income)),
          debt_service_ratio_after: after,
          remaining_monthly_cash: income - obligations - payment - (essentials || Decimals.zero),
          band: band_for(after),
          assumptions: assumptions
        ))
      rescue Decimals::InvalidNumber
        Result.unsupported(:invalid_number)
      end

      def self.band_for(ratio)
        return :low if ratio <= MODERATE_RATIO_CONVENTION
        return :moderate if ratio <= HIGH_RATIO_CONVENTION
        :high
      end
    end
  end
end
