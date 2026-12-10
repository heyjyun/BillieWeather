require "test_helper"

# Read-only download of web financial data for the apps' local databases.
class ClientApiFinanceTest < ActionDispatch::IntegrationTest
  PASSWORD = "a-long-test-password-1"
  FIXTURE = Rails.root.join("packages/finance-core/fixtures/statements/basic-amount.csv")

  setup do
    @user = create(:onboarded_user, email: "sync@example.com", password: PASSWORD, password_confirmation: PASSWORD, usage_region: "US")
    @other = create(:onboarded_user, email: "other@example.com", usage_region: "US")
    [@user, @other].each do |user|
      Finance::StatementImporter.new(user: user, file: Rack::Test::UploadedFile.new(FIXTURE, "text/csv", original_filename: "basic-amount.csv"), currency: "USD").call
    end
    Finance::MerchantRule.remember!(user: @user, description: "ZED BAKERS 1", amount: -5, category: "Business")
    post "/api/client/v1/session", params: {email: @user.email, password: PASSWORD}, as: :json
    @auth = {"Authorization" => "Bearer #{response.parsed_body["token"]}"}
  end

  test "requires a valid token" do
    %w[/api/client/v1/finance /api/client/v1/finance/statements /api/client/v1/finance/transactions /api/client/v1/finance/rules].each do |path|
      get path, as: :json
      assert_response :unauthorized
    end
  end

  test "returns only the signed-in person's statements, transactions, and rules, with exact amounts" do
    get "/api/client/v1/finance/statements", headers: @auth, as: :json
    statements = response.parsed_body["statements"]
    assert_equal 1, statements.length
    assert_equal Finance::Statement.where(user_id: @user.id).pluck(:id), statements.map { |s| s["id"] }
    assert_equal({"filename" => "basic-amount.csv", "currency" => "USD", "transaction_count" => 9, "closing_balance" => "3448.65", "closing_balance_on" => "2026-02-11"},
      statements.first.slice("filename", "currency", "transaction_count", "closing_balance", "closing_balance_on"))

    get "/api/client/v1/finance/transactions", headers: @auth, as: :json
    rows = response.parsed_body["transactions"]
    assert_equal 9, rows.length
    assert rows.all? { |row| row["statement_id"] == statements.first["id"] }
    payroll = rows.find { |row| row["description"] == "ACME CORP PAYROLL" }
    assert_equal({"booked_on" => "2026-01-02", "amount" => "2500.0", "category" => "Salary", "tax_review" => false, "excluded" => false},
      payroll.slice("booked_on", "amount", "category", "tax_review", "excluded"))
    assert_nil response.parsed_body["next_after_id"]
    other_ids = Finance::Transaction.where(user_id: @other.id).pluck(:id)
    assert_empty rows.map { |row| row["id"] } & other_ids

    get "/api/client/v1/finance/rules", headers: @auth, as: :json
    assert_equal [{"merchant_key" => "zed bakers", "income" => false, "category" => "Business"}], response.parsed_body["rules"]
  end

  test "statement pages preserve order and payload without changing the original list" do
    Finance::Statement.create!(user: @user, filename: "second.csv", currency: "USD", sha256: "4" * 64, transaction_count: 1)
    get "/api/client/v1/finance", headers: @auth, as: :json
    assert_equal 2_000, response.parsed_body.fetch("statement_page_size")
    get "/api/client/v1/finance/statements", headers: @auth, as: :json
    original = response.parsed_body.fetch("statements")
    assert_equal 2, original.length
    refute response.parsed_body.key?("next_after_id")

    get "/api/client/v1/finance/statements", params: {after_id: 0, limit: 1}, headers: @auth, as: :json
    assert_response :success
    assert_equal [original.first], response.parsed_body.fetch("statements")
    assert_equal original.first.fetch("id"), response.parsed_body.fetch("next_after_id")

    get "/api/client/v1/finance/statements", params: {after_id: original.first.fetch("id"), limit: 1}, headers: @auth, as: :json
    assert_equal [original.last], response.parsed_body.fetch("statements")
    assert_nil response.parsed_body.fetch("next_after_id")
  end

  # Merchants, projects and tags (Finance::DimensionsController's own models) are the other
  # classification dimensions the Categories redesign added; the apps download them piggy-backed on
  # `/categories` (config/routes.rb was held by another session; see the controller's comment),
  # by their own stable ids, so a device's copy never re-mints an id a transaction already references.
  test "categories also carries the person's merchants, projects, and tags by their own ids, archived ones included" do
    merchant = Finance::Merchant.create!(user: @user, name: "Zed Bakers")
    project = Finance::Project.create!(user: @user, name: "Kitchen remodel", archived_at: Time.current)
    tag = Finance::Tag.create!(user: @user, name: "Reimbursable", note: "Ask the office")
    Finance::Merchant.create!(user: @other, name: "Someone else's merchant") # never leaks across accounts

    get "/api/client/v1/finance/categories", headers: @auth, as: :json
    assert_response :success
    body = response.parsed_body
    assert_equal [{"id" => merchant.id, "name" => "Zed Bakers", "note" => nil, "archived" => false, "updated_at" => merchant.updated_at.utc.iso8601(6)}], body["merchants"]
    assert_equal [{"id" => project.id, "name" => "Kitchen remodel", "note" => nil, "archived" => true, "updated_at" => project.updated_at.utc.iso8601(6)}], body["projects"]
    assert_equal [{"id" => tag.id, "name" => "Reimbursable", "note" => "Ask the office", "archived" => false, "updated_at" => tag.updated_at.utc.iso8601(6)}], body["tags"]
  end

  test "transactions carry their merchant, project, and tag ids, not just names" do
    row = @user.finance_transactions.order(:id).first
    merchant = Finance::Merchant.create!(user: @user, name: "Zed Bakers")
    project = Finance::Project.create!(user: @user, name: "Kitchen remodel")
    tag = Finance::Tag.create!(user: @user, name: "Reimbursable")
    row.update!(merchant: merchant, project: project)
    row.tags << tag

    get "/api/client/v1/finance/transactions", headers: @auth, as: :json
    download = response.parsed_body.fetch("transactions").find { |t| t["id"] == row.id }
    assert_equal [merchant.id, project.id, [tag.id]], download.values_at("merchant_id", "project_id", "tag_ids")

    untouched = @user.finance_transactions.order(:id).second
    other = response.parsed_body.fetch("transactions").find { |t| t["id"] == untouched.id }
    assert_equal [nil, nil, []], other.values_at("merchant_id", "project_id", "tag_ids")
  end

  # PWA-194: assigning or removing an existing tag touches only the join table, which the version used to ignore.
  test "the version changes when an existing tag is assigned, moved, or removed" do
    version = -> { get("/api/client/v1/finance", headers: @auth, as: :json) && response.parsed_body["version"] }
    first_tag = Finance::Tag.create!(user: @user, name: "Trip")
    second_tag = Finance::Tag.create!(user: @user, name: "Gift")
    entry = Finance::Transaction.where(user_id: @user.id).order(:id).first
    before = version.call

    Finance::TransactionTag.create!(finance_transaction: entry, tag: first_tag)
    assigned = version.call
    refute_equal before, assigned, "an assignment changes the version"

    Finance::TransactionTag.where(transaction_id: entry.id).delete_all
    Finance::TransactionTag.create!(finance_transaction: entry, tag: second_tag)
    moved = version.call
    refute_equal assigned, moved, "moving the entry to another tag (same count) changes the version"

    Finance::TransactionTag.where(transaction_id: entry.id).delete_all
    assert_equal before, version.call, "removing it returns to the untagged version"

    # Another person's assignments do not affect this version.
    theirs = Finance::Tag.create!(user: @other, name: "Theirs")
    Finance::TransactionTag.create!(finance_transaction: Finance::Transaction.where(user_id: @other.id).first, tag: theirs)
    assert_equal before, version.call
  end

  test "the version changes when a merchant, project, or tag is added, renamed, archived, or deleted" do
    version = -> { get("/api/client/v1/finance", headers: @auth, as: :json) && response.parsed_body["version"] }
    first = version.call

    merchant = travel_to(1.second.from_now) { Finance::Merchant.create!(user: @user, name: "Zed Bakers") }
    second = version.call
    refute_equal first, second

    travel_to(2.seconds.from_now) { merchant.update!(name: "Zed Bakers & Co") }
    third = version.call
    refute_equal second, third

    travel_to(3.seconds.from_now) { merchant.destroy! }
    fourth = version.call
    refute_equal third, fourth

    # Another person's merchants do not affect this version.
    travel_to(4.seconds.from_now) { Finance::Merchant.create!(user: @other, name: "Not mine") }
    assert_equal fourth, version.call
  end

  test "statement downloads carry the original denomination and immutable transaction quotes" do
    row = @user.finance_transactions.order(:id).first
    quote = {from: "USD", to: "EUR", on: row.booked_on.iso8601, rate: "0.801299", source: "Statement settlement"}.stringify_keys
    row.update!(settlement_fx: quote)
    get "/api/client/v1/finance/transactions", headers: @auth, as: :json
    assert_response :success
    download = response.parsed_body.fetch("transactions").find { |t| t["id"] == row.id }
    assert_equal ["USD", quote, nil], download.values_at("source_currency", "settlement_fx", "confirmed_fx")
  end

  test "pages transactions by id" do
    get "/api/client/v1/finance/transactions", params: {limit: 4}, headers: @auth
    first = response.parsed_body
    assert_equal 4, first["transactions"].length
    get "/api/client/v1/finance/transactions", params: {limit: 4, after_id: first["next_after_id"]}, headers: @auth
    second = response.parsed_body
    get "/api/client/v1/finance/transactions", params: {limit: 4, after_id: second["next_after_id"]}, headers: @auth
    third = response.parsed_body
    ids = [first, second, third].flat_map { |page| page["transactions"].map { |row| row["id"] } }
    assert_equal Finance::Transaction.where(user_id: @user.id).order(:id).pluck(:id), ids
    assert_nil third["next_after_id"]
  end

  test "the version changes when web data is edited, added, or deleted, and not otherwise" do
    version = -> { get("/api/client/v1/finance", headers: @auth, as: :json) && response.parsed_body["version"] }
    first = version.call
    assert_equal "USD", response.parsed_body["currency"]
    assert_equal 9, response.parsed_body["transaction_count"]
    assert_equal first, version.call

    travel 1.second do
      Finance::Transaction.where(user_id: @user.id).first.update!(category: "Shopping")
    end
    second = version.call
    refute_equal first, second

    Finance::Transaction.where(user_id: @user.id).last.destroy!
    refute_equal second, version.call

    # Another person's changes do not affect this version.
    third = version.call
    travel 2.seconds do
      Finance::Transaction.where(user_id: @other.id).first.update!(category: "Shopping")
    end
    assert_equal third, version.call
  end

  test "the summary includes counts, the date range, and approximate storage" do
    get "/api/client/v1/finance", headers: @auth, as: :json
    body = response.parsed_body
    assert_equal [1, 9, 1, 0], body.values_at("statement_count", "transaction_count", "rule_count", "pending_import_count")
    assert_equal ["2026-01-02", "2026-02-11"], body.values_at("period_start", "period_end")
    assert body["storage_bytes"] > 500, "rows take real space"
    assert body["last_updated_at"].present?
    get "/api/client/v1/finance/statements", headers: @auth, as: :json
    assert_equal ["2026-01-02", "2026-02-11"], response.parsed_body["statements"].first.values_at("period_start", "period_end")
  end

  test "deletes one cloud statement at a time, only the person's own" do
    mine = Finance::Statement.find_by!(user_id: @user.id)
    theirs = Finance::Statement.find_by!(user_id: @other.id)
    delete "/api/client/v1/finance/statements/#{theirs.id}", headers: @auth, as: :json
    assert_response :not_found
    assert Finance::Statement.exists?(theirs.id)

    delete "/api/client/v1/finance/statements/#{mine.id}", headers: @auth, as: :json
    assert_response :success
    assert_equal({"id" => mine.id, "transactions" => 9}, response.parsed_body["deleted"])
    assert_equal 0, Finance::Transaction.where(user_id: @user.id).count
    assert_equal 1, Finance::MerchantRule.where(user_id: @user.id).count, "rules and the rest of the account stay"
    delete "/api/client/v1/finance/statements/#{theirs.id}", as: :json
    assert_response :unauthorized
  end

  test "deleting the whole cloud database needs the typed confirmation and only touches this person" do
    delete "/api/client/v1/finance", headers: @auth, as: :json
    assert_response :unprocessable_entity
    assert_equal 1, Finance::Statement.where(user_id: @user.id).count

    @user.update!(cloud_database_name: "Family books")
    # The token and the confirmation are not enough: the password the person just typed goes with it
    # (RecentAuthentication; test/integration/sensitive_action_reauthentication_test.rb).
    delete "/api/client/v1/finance", params: {confirm: "delete"}, headers: @auth, as: :json
    assert_response :forbidden
    assert_equal 1, Finance::Statement.where(user_id: @user.id).count
    delete "/api/client/v1/finance", params: {confirm: "delete", current_password: PASSWORD}, headers: @auth, as: :json
    assert_response :success
    assert_equal 0, Finance::Statement.where(user_id: @user.id).count
    assert_equal 0, Finance::Transaction.where(user_id: @user.id).count
    assert_equal 0, Finance::MerchantRule.where(user_id: @user.id).count
    assert_equal 1, Finance::Statement.where(user_id: @other.id).count, "other accounts are untouched"
    assert_equal "Family books", @user.reload.cloud_database_name, "the name stays"

    delete "/api/client/v1/finance", params: {confirm: "delete"}, as: :json
    assert_response :unauthorized
  end

  test "names the cloud database, and the summary returns the name" do
    patch "/api/client/v1/finance", params: {name: "  Home   books \u0007 "}, headers: @auth, as: :json
    assert_response :success
    assert_equal "Home books", response.parsed_body["name"]
    get "/api/client/v1/finance", headers: @auth, as: :json
    assert_equal "Home books", response.parsed_body["name"]
    patch "/api/client/v1/finance", params: {name: "x" * 61}, headers: @auth, as: :json
    assert_response :unprocessable_entity
    patch "/api/client/v1/finance", params: {name: ""}, headers: @auth, as: :json
    assert_nil response.parsed_body["name"]
  end

  def upload(statement, headers: @auth)
    post "/api/client/v1/finance/statements", params: {statement: statement}, headers: headers, as: :json
  end

  def statement_payload(sha: "a" * 64, currency: "USD", rows: nil)
    {filename: "from-mac.csv", currency: currency, sha256: sha, closing_balance: "90.50", closing_balance_on: "2026-02-02",
     transactions: rows || [
       {booked_on: "2026-02-01", description: "Coffee", amount: "-4.50", category: "Food & dining", tax_review: false, excluded: false},
       {booked_on: "2026-02-02", description: "Pay", amount: "95.00", category: "Income", tax_review: false, excluded: true}
     ]}
  end

  test "uploads one statement from a local database, once" do
    assert_difference -> { Finance::Statement.where(user_id: @user.id).count } => 1, -> { Finance::Transaction.where(user_id: @user.id).count } => 2 do
      upload(statement_payload)
    end
    assert_response :created
    assert_equal true, response.parsed_body["created"]
    statement = Finance::Statement.find(response.parsed_body["id"])
    assert_equal @user.id, statement.user_id
    assert_equal 2, statement.transaction_count
    assert_equal BigDecimal("90.50"), statement.closing_balance
    assert_equal [BigDecimal("-4.5"), BigDecimal(95)], statement.transactions.order(:booked_on).pluck(:amount)
    assert statement.transactions.find_by(description: "Pay").excluded

    assert_no_difference -> { Finance::Statement.count } do
      upload(statement_payload)
    end
    assert_response :success
    assert_equal false, response.parsed_body["created"]
    assert_equal statement.id, response.parsed_body["id"]
  end

  test "an upload is rejected when it would mix currencies or contains bad rows" do
    assert_no_difference -> { Finance::Statement.count } do
      upload(statement_payload(currency: "EUR"))
      assert_response :conflict
      assert_equal "USD", response.parsed_body["currency"]
      upload(statement_payload(rows: [{booked_on: "2026-02-01", description: "x", amount: "1.001", category: "Income"}]))
      assert_response :unprocessable_entity
      # Unknown names become custom categories (see finance_categories_test.rb); unusable ones are refused.
      upload(statement_payload(rows: [{booked_on: "2026-02-01", description: "x", amount: "1.00", category: "x" * 41}]))
      assert_response :unprocessable_entity
      upload(statement_payload(rows: [{booked_on: "2026-02-01", description: "x", amount: "1.00", category: "  "}]))
      assert_response :unprocessable_entity
      upload(statement_payload(rows: []))
      assert_response :unprocessable_entity
      upload(statement_payload(sha: "nothex"))
      assert_response :unprocessable_entity
      upload(statement_payload, headers: {})
      assert_response :unauthorized
    end
  end

  test "apps still cannot edit or replace individual transactions" do
    %w[post patch put delete].each do |verb|
      assert_raises(ActionController::RoutingError) { Rails.application.routes.recognize_path("/api/client/v1/finance/transactions", method: verb) }
    end
  end

  test "uploaded statements preserve explicit kinds and original bank descriptions" do
    rows = [{booked_on: "2026-10-15", description: "My edited label", original_description: "ZXQ OUTFITTERS 0042",
             amount: "30.00", category: "Uncategorized", kind: "refund", tax_review: false, excluded: false}]
    upload(statement_payload(rows: rows))
    assert_response :created
    entry = Finance::Statement.find(response.parsed_body["id"]).transactions.sole
    assert_equal ["refund", "My edited label", "ZXQ OUTFITTERS 0042"], [entry.kind, entry.description, entry.original_description]

    # Re-uploading the same bank row with another display label must still deduplicate.
    upload(statement_payload(sha: "b" * 64, rows: rows.map { |row| row.merge(description: "Another edited label") }))
    assert_response :conflict
    assert_equal "all_duplicates", response.parsed_body["error"]
  end

  test "invalid transferred classification or evidence is rejected without inserting anything" do
    [{kind: "made_up"}, {original_description: ""}, {original_description: "x" * 501}, {original_description: 42}].each do |invalid|
      payload = statement_payload
      payload[:transactions][0].merge!(invalid)
      assert_no_difference -> { Finance::Transaction.count } do
        upload(payload)
      end
      assert_response :unprocessable_entity
    end
    upload(statement_payload(rows: ["malformed"]))
    assert_response :unprocessable_entity
  end

  # Synthetic statements. The device names the account (bank, last four digits, kind).
  def card_upload(sha, rows, account: {institution: "Capital One", last4: "9876", kind: "credit_card"})
    post "/api/client/v1/finance/statements", headers: @auth, as: :json, params: {statement: {filename: "card.csv", currency: "USD", sha256: sha,
                                                                                              account: account, transactions: rows.map { |date, description, amount| {booked_on: date, description: description, amount: amount, category: "Uncategorized"} }}.compact}
  end

  test "an uploaded statement is filed under the account the device identified, shared with website imports of it" do
    card_upload("a" * 64, [["2026-10-03", "ZXQ OUTFITTERS", "-80.00"], ["2026-10-15", "ZXQ OUTFITTERS RETURN", "30.00"]])
    assert_response :created
    statement = Finance::Statement.find(response.parsed_body["id"])
    account = statement.bank_account
    assert_equal ["Capital One", "9876", "credit_card", @user.id], [account.bank_name, account.last4, account.account_type, account.user_id]
    assert_equal [account.id], statement.transactions.pluck(:bank_account_id).uniq
    # Money in on a card is a refund, never income.
    assert_equal({BigDecimal("-80") => "expense", BigDecimal(30) => "refund"}, statement.transactions.pluck(:amount, :kind).to_h)
    # The website's own detector gives the same account for the same card.
    identity = Finance::StatementAccountIdentity.from_pdf(text: "Capital One\nCredit card statement\nAccount ending in 9876\n")
    assert_equal account, Finance::BankAccount.resolve(user: @user, identity: identity)
  end

  test "an overlapping upload of the same account adds only new rows; the same rows on another account are kept" do
    card_upload("a" * 64, [["2026-10-03", "ZXQ OUTFITTERS", "-80.00"]])
    card_upload("b" * 64, [["2026-10-03", "ZXQ OUTFITTERS", "-80.00"], ["2026-10-20", "ZXQ GROCERY", "-12.00"]])
    assert_response :created
    assert_equal 1, response.parsed_body["skipped_duplicates"]
    card_upload("c" * 64, [["2026-10-03", "ZXQ OUTFITTERS", "-80.00"]], account: {institution: "Capital One", last4: "1111", kind: "credit_card"})
    assert_response :created
    assert_equal 0, response.parsed_body["skipped_duplicates"]
    assert_equal 2, Finance::Transaction.where(user_id: @user.id, description: "ZXQ OUTFITTERS").count
    assert_equal 0, Finance::BankAccount.where(user_id: @other.id, last4: %w[9876 1111]).count
  end

  test "an account identity that is malformed or carries a full number is rejected without storing anything" do
    before = Finance::Statement.count
    [{institution: "Capital One", last4: "4111111111119876", kind: "credit_card"}, {institution: "Capital One", last4: "9876", kind: "wallet"}, "9876"].each do |account|
      card_upload("d" * 64, [["2026-10-03", "ZXQ OUTFITTERS", "-80.00"]], account: account)
      assert_response :unprocessable_entity
    end
    assert_equal before, Finance::Statement.count
    assert_equal 0, Finance::BankAccount.where(user_id: @user.id, last4: "9876").count
    # No bank or an unknown kind: accepted, but not filed under an account.
    card_upload("e" * 64, [["2026-10-03", "ZXQ OUTFITTERS", "-80.00"]], account: {institution: nil, last4: "9876", kind: "unknown"})
    assert_response :created
    assert_nil Finance::Statement.find(response.parsed_body["id"]).bank_account_id
  end
end
