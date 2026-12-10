require "test_helper"

# The download fingerprint (`GET /api/client/v1/finance`, `version`) under clock skew (PWA-200, sync-contract.md §9).
# During a failover two runtimes write the same database: the Mac primary and the Cloud Run standby. A writer whose
# clock is behind stamps its edit with an `updated_at` earlier than the newest row's, so `max(updated_at)` and the
# count do not move. The version must change anyway, or the apps never download the edit.
class ClientApiSyncFingerprintTest < ActionDispatch::IntegrationTest
  PASSWORD = "a-long-test-password-1"
  FIXTURE = Rails.root.join("packages/finance-core/fixtures/statements/basic-amount.csv")

  setup do
    @user = create(:onboarded_user, email: "fingerprint@example.com", password: PASSWORD, password_confirmation: PASSWORD, usage_region: "US")
    @other = create(:onboarded_user, email: "fingerprint-other@example.com", usage_region: "US")
    [@user, @other].each do |user|
      Finance::StatementImporter.new(user: user, file: Rack::Test::UploadedFile.new(FIXTURE, "text/csv", original_filename: "basic-amount.csv"), currency: "USD").call
    end
    post "/api/client/v1/session", params: {email: @user.email, password: PASSWORD}, as: :json
    @auth = {"Authorization" => "Bearer #{response.parsed_body["token"]}"}
  end

  def version
    get "/api/client/v1/finance", headers: @auth, as: :json
    assert_response :success
    response.parsed_body.fetch("version")
  end

  test "an edit stamped by a writer whose clock is behind still changes the version" do
    rows = Finance::Transaction.where(user_id: @user.id).order(:id).to_a
    assert_operator rows.length, :>=, 2
    newest = rows.map(&:updated_at).max
    # The newest row is stamped ahead (the other runtime's clock); the edit below is stamped an hour earlier.
    rows.last.update_columns(updated_at: newest + 1.hour)
    before = version

    skewed = newest - 1.hour
    rows.first.update_columns(description: "Edited on the standby", updated_at: skewed)
    assert_equal Finance::Transaction.where(user_id: @user.id).count, rows.length, "the count did not move"
    assert_equal (newest + 1.hour).to_i, Finance::Transaction.where(user_id: @user.id).maximum(:updated_at).to_i, "max(updated_at) did not move"
    refute_equal before, version, "a skewed edit changes the version"
  end

  test "a skewed edit outside transactions changes the version too" do
    statement = Finance::Statement.where(user_id: @user.id).first
    before = version
    statement.update_columns(updated_at: statement.updated_at - 1.day)
    after_statement = version
    refute_equal before, after_statement

    category = Finance::Category.for_user(@user).order(:id).first
    category.update_columns(updated_at: category.updated_at - 1.day)
    after_category = version
    refute_equal after_statement, after_category

    old = Finance::MerchantRule.create!(user: @user, merchant_key: "familiar market", income: false, category: "Shopping", updated_at: 1.day.ago)
    Finance::MerchantRule.create!(user: @user, merchant_key: "another market", income: false, category: "Shopping")
    before_rule_edit = version
    old.update_columns(category: "Groceries", updated_at: old.updated_at - 1.hour)
    refute_equal before_rule_edit, version
  end

  test "the version is stable without changes and ignores another person's skewed edits" do
    before = version
    assert_equal before, version
    theirs = Finance::Transaction.where(user_id: @other.id).first
    theirs.update_columns(updated_at: theirs.updated_at - 1.hour)
    assert_equal before, version
  end
end
