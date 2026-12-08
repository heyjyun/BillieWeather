require "test_helper"

class SemanticReviewTest < ActiveSupport::TestCase
  CASES = JSON.parse(Rails.root.join("packages/finance-core/fixtures/semantic-review-cases.json").read).fetch("cases")

  CASES.each do |c|
    test c["name"] do
      context = Finance::AccountContext.new(**(c["context"] || {}).transform_keys(&:to_sym))
      assert_equal c["reasons"], Finance::SemanticReview.call(c["entry"], account_context: context)
    end
  end
end
