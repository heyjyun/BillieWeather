module Finance
  module Financing
    # Estimated APR by internal rate of return (IRR).
    #
    # Solves for the periodic rate i where
    #   net_proceeds = sum_k payments[k-1] / (1+i)^k     (k = 1..n, equal periods)
    # and reports estimated_apr = i * periods_per_year * 100 (nominal annual percentage, the
    # actuarial method with unit periods). Actual day counts and odd first periods are ignored, so this
    # is an estimate, not a regulatory APR disclosure.
    #
    # Method: bisection on BigDecimal over i in [0, 10] (0%..1000% per period) until the bracket is
    # narrower than TOLERANCE (1e-12 per period) or MAX_ITERATIONS; result rounded half-up to
    # APR_SCALE (4) decimals of a percent. Returns nil when no non-negative rate solves the equation
    # (payments total less than the proceeds) or the inputs are degenerate.
    module Apr
      TOLERANCE = BigDecimal("1e-12")
      MAX_ITERATIONS = 200
      UPPER_BOUND = BigDecimal(10)
      APR_SCALE = 4

      module_function

      def estimate(net_proceeds:, payments:, periods_per_year:)
        proceeds = Decimals.parse(net_proceeds)
        flows = payments.map { |amount| Decimals.parse(amount) }
        return nil if proceeds.nil? || !proceeds.positive? || flows.empty? || flows.any?(&:nil?) || flows.any?(&:negative?)

        surplus_at_zero = flows.sum - proceeds
        return nil if surplus_at_zero.negative?
        return BigDecimal(0) if surplus_at_zero.zero?
        return nil if present_value(flows, UPPER_BOUND) > proceeds

        low = BigDecimal(0)
        high = UPPER_BOUND
        MAX_ITERATIONS.times do
          break if high - low < TOLERANCE
          mid = (low + high) / 2
          if present_value(flows, mid) > proceeds
            low = mid
          else
            high = mid
          end
        end
        ((low + high) / 2 * periods_per_year * 100).round(APR_SCALE, :half_up)
      end

      def present_value(flows, rate)
        discount = Decimals.div(BigDecimal(1), 1 + rate)
        factor = BigDecimal(1)
        flows.sum(BigDecimal(0)) do |amount|
          factor = (factor * discount).round(Decimals::PRECISION)
          amount * factor
        end
      end
    end
  end
end
