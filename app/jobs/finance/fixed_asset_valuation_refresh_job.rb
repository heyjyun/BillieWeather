module Finance
  # Daily Fixed Assets valuation review (FixedAssets::ValuationReview.run_due!). Makes no outside requests.
  # Run with `rake fixed_assets:valuation_reviews`; scheduling it (Cloud Run job) is an infrastructure item.
  class FixedAssetValuationRefreshJob < ApplicationJob
    queue_as :low

    def perform = FixedAssets::ValuationReview.run_due!
  end
end
