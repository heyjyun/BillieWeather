namespace :fixed_assets do
  desc "Mark Fixed Assets whose valuation review is due (no external requests)"
  task valuation_reviews: :environment do
    puts "fixed_assets:valuation_reviews processed=#{Finance::FixedAssets::ValuationReview.run_due!}"
  end
end
