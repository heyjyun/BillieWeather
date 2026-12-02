module Finance
  module FixedAssets
    module Valuation
      # Internal source: the person's own latest confirmed estimate ("My estimate"). It can be shown, but it is never a
      # verified market value and is used only when nothing stronger exists.
      class UserEstimateRecord < Provider
        def key = "user_estimate_record"
        def available? = true
        def internal? = true

        def fetch(asset, _request)
          estimate = asset.valuations.to_a.select { |v| v.confirmed? && v.source == "manual" }.max_by { |v| [v.valued_on, v.id.to_i] }
          return [] unless estimate
          [Evidence.new(kind: "user_estimate", source: key, amount: estimate.amount, currency: estimate.currency.presence || asset.currency,
            observed_at: estimate.valued_on)]
        end
      end
    end
  end
end
