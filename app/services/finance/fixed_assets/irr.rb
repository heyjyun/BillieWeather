module Finance
  module FixedAssets
    # Annualized internal rate of return for dated cash flows (XIRR, actual/365). Returns nil when the flows
    # do not have both signs or no rate in (−99%, +1000%) makes their value zero, so a doubtful answer is
    # never shown as a number.
    module Irr
      LOW = -0.99
      HIGH = 10.0

      module_function

      # flows: [[Date, Numeric], ...]
      def xirr(flows)
        flows = flows.map { |day, amount| [day, amount.to_f] }.reject { |_, amount| amount.zero? }
        return if flows.length < 2
        return unless flows.any? { |_, a| a.negative? } && flows.any? { |_, a| a.positive? }
        start = flows.map(&:first).min
        npv = ->(rate) { flows.sum { |day, amount| amount / (1 + rate)**((day - start).to_f / 365) } }
        low, high = LOW, HIGH
        f_low, f_high = npv.call(low), npv.call(high)
        return if f_low.nan? || f_high.nan? || f_low * f_high > 0
        200.times do
          mid = (low + high) / 2
          f_mid = npv.call(mid)
          return mid.round(6) if f_mid.abs < 1e-7 || (high - low) < 1e-9
          if f_low * f_mid <= 0
            high = mid
          else
            low, f_low = mid, f_mid
          end
        end
        ((low + high) / 2).round(6)
      end
    end
  end
end
