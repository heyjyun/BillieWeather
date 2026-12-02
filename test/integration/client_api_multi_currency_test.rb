require "test_helper"

# The apps' download carries the multi-currency lifecycle fields (docs/architecture/multi-currency-ledger.md §3–4)
# as exact strings, plus the Resolver's settlement summary.
class ClientApiMultiCurrencyTest < ActionDispatch::IntegrationTest
  PASSWORD = "a-long-test-password-1"
  FIXTURE = Rails.root.join("packages/finance-core/fixtures/statements/basic-amount.csv")

  setup do
    @user = create(:onboarded_user, email: "mc-sync@example.com", password: PASSWORD, password_confirmation: PASSWORD, usage_region: "US")
    Finance::StatementImporter.new(user: @user, file: Rack::Test::UploadedFile.new(FIXTURE, "text/csv", original_filename: "basic-amount.csv"), currency: "USD").call
    post "/api/client/v1/session", params: {email: @user.email, password: PASSWORD}, as: :json
    @auth = {"Authorization" => "Bearer #{response.parsed_body["token"]}"}
  end

  def download(id)
    get "/api/client/v1/finance/transactions", headers: @auth, as: :json
    assert_response :success
    response.parsed_body.fetch("transactions").find { |t| t["id"] == id }
  end

  test "existing rows download with the default lifecycle" do
    row = @user.finance_transactions.order(:id).first
    payload = download(row.id)
    assert_equal({"original_amount" => nil, "original_currency" => nil, "bank_posting_status" => "posted", "settlement_status" => "not_required",
      "reconciliation_status" => "unreconciled", "settled_amount" => nil, "settled_currency" => nil, "settled_on" => nil},
      payload.slice(*%w[original_amount original_currency bank_posting_status settlement_status reconciliation_status settled_amount settled_currency settled_on]))
    assert_equal({"amount" => row.amount.to_d.round(2).to_s("F").then { |t| t.match?(/\.\d\z/) ? "#{t}0" : t }, "currency" => "USD"}, payload.dig("settlement", "confirmed"))
    assert_nil payload.dig("settlement", "effective_rate")
  end

  test "pending and settled foreign rows download exact strings and the settlement rate" do
    row = @user.finance_transactions.where("amount < 0").order(:id).first
    row.update_columns(original_amount: BigDecimal("-100"), original_currency: "EUR", bank_posting_status: "pending", settlement_status: "unsettled")
    pending = download(row.id)
    assert_equal ["-100.0", "EUR", "pending", "unsettled", nil], pending.values_at("original_amount", "original_currency", "bank_posting_status", "settlement_status", "settled_amount")
    assert_nil pending.dig("settlement", "confirmed")

    card = Finance::BankAccount.create!(user: @user, manual: true, name: "Synthetic card", account_type: "credit_card", currency: "USD")
    row.update_columns(bank_account_id: card.id)
    Finance::Settlements::Recorder.attach!(transaction: row.reload, amount: "-108.50", currency: "USD", on: row.booked_on + 2)
    settled = download(row.id)
    assert_equal ["-108.5", "USD", (row.booked_on + 2).iso8601, "settled"], settled.values_at("settled_amount", "settled_currency", "settled_on", "settlement_status")
    assert_equal({"amount" => "-108.50", "currency" => "USD"}, settled.dig("settlement", "confirmed"))
    assert_equal 1, settled.dig("settlement", "allocation_count")
    assert_equal({"rate" => "1.085", "from" => "EUR", "to" => "USD", "source" => "derived"}, settled.dig("settlement", "effective_rate"))
  end

  test "a statement row used as a web entry's settlement still downloads, so devices keep that purchase" do
    row = @user.finance_transactions.where("amount < 0").order(:id).first
    card = Finance::BankAccount.create!(user: @user, manual: true, name: "Synthetic card", account_type: "credit_card", currency: "USD")
    row.update_columns(bank_account_id: card.id)
    entry = Finance::Transaction.create!(user: @user, bank_account: card, booked_on: row.booked_on, description: "Synthetic purchase",
      amount: BigDecimal("-90"), source_currency: "EUR", kind: "expense", category: "Shopping", entry_origin: "manual")
    Finance::Settlements::Recorder.attach!(transaction: entry, amount: row.amount, currency: "USD", on: row.booked_on, source_row: row)
    assert_equal entry.id, row.reload.settled_into_id
    payload = download(row.id)
    assert payload, "the retired bank row is still part of the download"
    assert_equal row.amount.to_d, BigDecimal(payload["amount"])
    assert_nil download(entry.id), "web manual entries are not part of the device download"
  end

  test "the version digest includes the multi-currency payload token" do
    get "/api/client/v1/finance", headers: @auth, as: :json
    assert_response :success
    assert_match(/\A[0-9a-f]{64}\z/, response.parsed_body["version"])
    assert_includes File.read(Rails.root.join("app/controllers/client_api/v1/finance_controller.rb")), '"multi-currency-v1"'
  end
end
