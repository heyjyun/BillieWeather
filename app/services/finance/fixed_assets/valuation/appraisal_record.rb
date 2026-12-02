module Finance
  module FixedAssets
    module Valuation
      # Internal source: the latest confirmed professional appraisal on the asset's valuation history.
      class AppraisalRecord < Provider
        def key = "appraisal_record"
        def available? = true
        def internal? = true

        def fetch(asset, _request)
          appraisal = asset.valuations.to_a.select { |v| v.confirmed? && (v.source == "appraisal" || v.method == "professional_appraisal") }
            .max_by { |v| [v.valued_on, v.id.to_i] }
          return [] unless appraisal
          [Evidence.new(kind: "appraisal", source: key, attribution: appraisal.note, amount: appraisal.amount,
            currency: appraisal.currency.presence || asset.currency, observed_at: appraisal.valued_on, range_low: appraisal.range_low,
            range_high: appraisal.range_high)]
        end
      end
    end
  end
end
