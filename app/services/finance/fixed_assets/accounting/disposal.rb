require "bigdecimal"

module Finance
  module FixedAssets
    module Accounting
      # Gain or loss on disposal. It is calculated for display only and never posted. A loan secured on the asset is
      # never assumed to be settled: cash after debt is reported only when the remaining debt is given.
      module Disposal
        module_function

        # net_proceeds = proceeds − costs; gain_or_loss = net_proceeds − carrying_amount (negative = loss);
        # cash_after_debt = net_proceeds − remaining_debt, or nil when remaining_debt is not given.
        # Any nil required input gives nil figures rather than treating it as 0.
        def calculate(carrying_amount:, proceeds:, costs:, remaining_debt: nil)
          carrying = amount(carrying_amount)
          gross = amount(proceeds)
          selling = amount(costs)
          debt = amount(remaining_debt)
          net = gross && selling && (gross - selling)
          {
            net_proceeds: net,
            gain_or_loss: net && carrying && (net - carrying),
            cash_after_debt: net && debt && (net - debt)
          }
        end

        def amount(value)
          return if value.nil? || (value.is_a?(String) && value.strip.empty?)
          value.is_a?(BigDecimal) ? value : BigDecimal(value.to_s)
        end
      end
    end
  end
end
