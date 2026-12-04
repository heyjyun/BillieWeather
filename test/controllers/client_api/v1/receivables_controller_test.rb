require "test_helper"

# Audit fix (item 4), app-side coverage: this read-only endpoint had no test at all before, even
# though it carries the same stale-snapshot-id risk as the web controller (see
# Finance::ReceivablesController#ensure_todays_snapshots! for the full explanation). Confirms the
# fix applies here too, not just on the website.
class ClientApi::V1::ReceivablesControllerTest < ActionDispatch::IntegrationTest
  setup do
    @user = create(:onboarded_user, usage_region: "US")
    @customer = Finance::ReceivableCustomer.create!(user: @user, name: "Acme Synthetic")
    @invoice = Finance::ReceivableInvoice.create!(user: @user, customer: @customer, amount: "250.00", currency: "USD",
      issued_on: Date.current - 20, due_on: Date.current - 5)
    @auth = {"Authorization" => "Bearer #{ClientApi::SessionToken.issue(@user).first}"}
  end

  test "requires a bearer token" do
    get "/api/client/v1/finance/receivables"
    assert_response :unauthorized
  end

  test "fetching the analysis ensures today's prediction snapshot exists" do
    assert_equal 0, Finance::ReceivablePredictionSnapshot.for_user(@user).count
    get "/api/client/v1/finance/receivables", headers: @auth
    assert_response :success
    snapshot = Finance::ReceivablePredictionSnapshot.for_user(@user).find_by(invoice: @invoice)
    refute_nil snapshot, "fetching the analysis must persist today's snapshot, not leave it to the daily sweep alone"
    assert_equal @user.finance_today, snapshot.generated_on
    row = response.parsed_body["invoices"].find { |item| item["id"] == @invoice.id }
    assert_equal snapshot.id, row["prediction_snapshot_id"]
  end
end
