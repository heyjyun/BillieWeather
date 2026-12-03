require "test_helper"
require_relative "../../support/billie_method_stub"
require_relative "../../support/managed_ai_helpers"

class Finance::InsightLearningControllerTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include BillieMethodStub
  include ManagedAiHelpers

  setup do
    @user = create(:onboarded_user, :with_managed_ai_consent, usage_region: "US")
    @ledger = Finance::Ledger.new(@user)
    sign_in @user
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

  test "show returns disjoint confirmed and pending buckets, never presenting a candidate as confirmed" do
    review(import(1))
    get finance_insight_learning_path(format: :json)
    assert_response :success
    body = response.parsed_body
    assert_equal [], body["confirmed_knowledge"]
    assert_equal 1, body["pending_candidates"].size
    assert_equal "zorblax atelier", body["pending_candidates"].first["match_key"]
  end

  test "insight feedback summary counts ratings on this user's cards" do
    insight = Finance::Insight.create!(user: @user, source: "rules", kind: "general", content: {}, generated_at: Time.current)
    profile = Finance::Profile.find_or_create_by!(user: @user)
    Finance::AssistantFeedback.apply(profile, "insight_rating:#{insight.id}", {"rating" => "helpful"})
    get finance_insight_learning_path(format: :json)
    assert_equal 1, response.parsed_body["insight_feedback_summary"]["helpful"]
  end

  test "rejecting a pending candidate removes it from pending and does not create confirmed knowledge" do
    review(import(1))
    post finance_insight_learning_reject_candidate_path(format: :json), params: {match_key: "zorblax atelier"}
    assert_response :success
    body = response.parsed_body
    assert_equal [], body["pending_candidates"]
    assert_equal [], body["confirmed_knowledge"]
  end

  test "rejecting without a match_key is rejected, not a silent no-op" do
    post finance_insight_learning_reject_candidate_path(format: :json), params: {}
    assert_response :unprocessable_entity
  end

  test "requires authentication" do
    sign_out @user
    get finance_insight_learning_path(format: :json)
    assert_response :unauthorized
  end
end
