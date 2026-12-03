require "test_helper"

# Desktop/native mirror of Finance::InsightLearningControllerTest, same Finance::LearningCenter
# overview, via bearer auth.
class ClientApiInsightLearningTest < ActionDispatch::IntegrationTest
  PASSWORD = "a-long-test-password-1"

  setup do
    @user = create(:onboarded_user, usage_region: "US", password: PASSWORD, password_confirmation: PASSWORD)
    @ledger = Finance::Ledger.new(@user)
  end

  def auth
    post "/api/client/v1/session", params: {email: @user.email, password: PASSWORD}, as: :json
    {"Authorization" => "Bearer #{response.parsed_body.fetch("token")}"}
  end

  def import(day)
    csv = StringIO.new("Date,Description,Amount\n2026-01-#{day.to_s.rjust(2, "0")},Zorblax Atelier,-#{day}.00\n")
    csv.define_singleton_method(:original_filename) { "synthetic.csv" }
    Finance::StatementImporter.new(user: @user, file: csv, currency: "USD").call
    @user.finance_transactions.order(:id).last
  end

  test "show returns disjoint confirmed and pending buckets" do
    headers = auth
    @ledger.update(import(1), {category: "Shopping"}, verify_category: true)
    get "/api/client/v1/insights/learning", headers: headers
    assert_response :success
    body = response.parsed_body
    assert_equal [], body["confirmed_knowledge"]
    assert_equal 1, body["pending_candidates"].size
    assert_equal "zorblax atelier", body["pending_candidates"].first["match_key"]
  end

  test "rejecting a pending candidate removes it from pending" do
    headers = auth
    @ledger.update(import(1), {category: "Shopping"}, verify_category: true)
    post "/api/client/v1/insights/learning/candidates/reject", params: {match_key: "zorblax atelier"}, headers: headers, as: :json
    assert_response :success
    assert_equal [], response.parsed_body["pending_candidates"]
  end

  test "rejecting without a match_key is rejected, not a silent no-op" do
    headers = auth
    post "/api/client/v1/insights/learning/candidates/reject", params: {}, headers: headers, as: :json
    assert_response :unprocessable_entity
  end

  test "without a bearer token the request is rejected" do
    get "/api/client/v1/insights/learning"
    assert_response :unauthorized
  end
end
