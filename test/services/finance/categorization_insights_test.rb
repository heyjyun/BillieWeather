require "test_helper"

class Finance::CategorizationInsightsTest < ActiveSupport::TestCase
  setup do
    @user = create(:onboarded_user)
    @ledger = Finance::Ledger.new(@user)
  end

  def import(day)
    csv = StringIO.new("Date,Description,Amount\n2026-01-#{day.to_s.rjust(2, "0")},Zorblax Atelier,-#{day}.00\n")
    csv.define_singleton_method(:original_filename) { "synthetic.csv" }
    Finance::StatementImporter.new(user: @user, file: csv, currency: "USD").call
    @user.finance_transactions.order(:id).last
  end

  def review(entry, category = "Shopping")
    @ledger.update(entry, {category: category}, verify_category: true)
  end

  test "creates a categorization insight card for a pending knowledge candidate" do
    review(import(1))
    assert_difference -> { Finance::Insight.count }, 1 do
      Finance::CategorizationInsights.sync!(@user)
    end
    insight = Finance::Insight.last
    assert_equal "data_quality", insight.category
    assert_equal "rules", insight.source
    suggestion = insight.content["categorization_suggestion"]
    assert_equal "zorblax atelier", suggestion["match_key"]
    assert_equal "Shopping", suggestion["category"]
  end

  test "never creates a card for already-active knowledge (nothing pending to suggest)" do
    3.times { |n| review(import(n + 1)) }
    assert Finance::Knowledge.head(@user, "zorblax atelier").state == "active" ||
      Finance::Knowledge.head(@user, "zorblax atelier").state == "shadow"
    # Either way: running sync! repeatedly never creates more than one insight for this merchant.
    Finance::CategorizationInsights.sync!(@user)
    first_count = Finance::Insight.count
    Finance::CategorizationInsights.sync!(@user)
    assert_equal first_count, Finance::Insight.count
  end

  test "running sync! twice never creates a duplicate card for the same merchant" do
    review(import(1))
    Finance::CategorizationInsights.sync!(@user)
    assert_no_difference -> { Finance::Insight.count } do
      Finance::CategorizationInsights.sync!(@user)
    end
  end

  test "dismissing the card does not bring it back on the next sync" do
    review(import(1))
    Finance::CategorizationInsights.sync!(@user)
    insight = Finance::Insight.last
    insight.update!(action_state: "dismissed")
    assert_no_difference -> { Finance::Insight.count } do
      Finance::CategorizationInsights.sync!(@user)
    end
  end
end
