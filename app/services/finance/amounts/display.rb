module Finance
  module Amounts
    # Converts a Resolver result into a display/reporting currency with the existing market valuation.
    # Derived only: the result is never written back to any financial record.
    module Display
      module_function

      # valuation: Finance::Fx::Valuation for the valuation day (current day for display, transaction day for
      # historical reports). Returns {amount:, currency:, estimated:, market:, complete:, components: [...]}
      def convert(resolution, to:, valuation:)
        units = Fx::Registry::UNITS.fetch(to)
        total = 0.to_r
        complete = !resolution[:estimate_incomplete]
        market = false
        components = resolution[:display_basis].map do |c|
          if c[:currency] == to
            value = Fx::Registry.decimal(c[:amount])
            total += value
            c.merge(converted_amount: Fx::Registry.fixed(value, units), converted_currency: to, rate_type: "identity")
          else
            result = valuation.convert(amount: c[:amount], from: c[:currency], to: to)
            if result[:converted_amount]
              market = true
              total += Fx::Registry.decimal(result[:converted_amount])
            else
              complete = false
            end
            c.merge(converted_amount: result[:converted_amount], converted_currency: to, rate_type: result[:rate_type],
              rate: result[:rate], snapshot_id: result[:snapshot_id], warnings: result[:warnings])
          end
        end
        complete = false if components.empty?
        {amount: (Fx::Registry.fixed(total, units) if complete), known_amount: Fx::Registry.fixed(total, units),
         currency: to, estimated: resolution[:estimated_display] || components.any? { |c| c[:kind] == "estimated" },
         market: market, complete: complete, components: components}
      end
    end
  end
end
