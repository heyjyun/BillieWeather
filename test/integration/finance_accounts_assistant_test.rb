require "test_helper"

# Accounts & Assets contextual AI, trusted side: the accounts.* commands (Finance::SmartCommand::AccountHandlers)
# through the same preview → confirm → execute → undo endpoints the command bar uses. Plans are built
# here the way the shared parser builds them (packages/billie-commands accountActions).
class FinanceAccountsAssistantTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  setup do
    travel_to Time.zone.local(2026, 11, 20, 12)
    @user = create(:onboarded_user, email: "accounts-ai@example.com", usage_region: "US")
    @other = create(:onboarded_user, email: "accounts-ai-other@example.com", usage_region: "US")
    sign_in @user
    get finance_accounts_path # creates the USD profile
    @checking = account(@user, "Everyday", "checking", 1200, bank_name: "Bank of America", last4: "4821", opening_balance_on: Date.new(2026, 11, 18))
    @card = account(@user, "Sapphire", "credit_card", -215.40, bank_name: "Chase", opening_balance_on: Date.new(2026, 9, 1))
    @euro = account(@user, "Travel", "savings", 280, currency: "EUR", opening_balance_on: Date.new(2026, 11, 19))
    @unknown = account(@user, "Old wallet", "cash", nil)
    @foreign = account(@other, "Secret", "checking", 999)
  end

  teardown { travel_back }

  def account(user, name, type, balance, **attrs)
    Finance::BankAccount.create!({user: user, manual: true, name: name, custom_name: name, account_type: type, opening_balance: balance || 0,
                                  balance_pending: balance.nil?, balance_snapshot: !balance.nil?, opening_balance_on: (Date.new(2026, 11, 1) unless balance.nil?), currency: "USD"}.merge(attrs))
  end

  def plan(action, args = {}, user: @user)
    {protocol: "nlae/1", planId: "acc-#{SecureRandom.hex(8)}", input: "test", status: "ready", language: "en",
     intent: {actionId: action, score: 1, matched: "test"}, arguments: args.transform_values { |v| {value: v, source: "input"} },
     scope: {product: "billieweather-web", tenant: Finance::SmartCommand::Executor.tenant_for(user)},
     ambiguity: {ambiguous: false, reasons: []}, clarification: nil, operations: [], notes: []}.deep_stringify_keys
  end

  def money(amount, currency = nil) = {"amountMinor" => (BigDecimal(amount.to_s) * 100).to_i, "currency" => currency, "comparator" => "eq"}

  def preview(action, args = {})
    post finance_command_preview_path, params: {plan: plan(action, args)}, as: :json
    assert_response :success
    response.parsed_body
  end

  def run!(action, args = {})
    previewed = preview(action, args)
    assert previewed["ok"], previewed.inspect
    post finance_command_execute_path, params: {protocol: "nlae/1", plan: previewed["plan"], confirmation: {confirmed: true}, idempotencyKey: previewed["plan"]["planId"]}, as: :json
    assert_response :success
    response.parsed_body
  end

  def read(action, args = {})
    post finance_command_execute_path, params: {protocol: "nlae/1", plan: plan(action, args), confirmation: {confirmed: false}}, as: :json
    assert_response :success
    body = response.parsed_body
    assert_equal "succeeded", body["status"], body.inspect
    body
  end

  def undo!(result)
    post finance_command_undo_path, params: {token: result.dig("undo", "token")}, as: :json
    assert_response :success
    response.parsed_body
  end

  # ---------- reads ----------

  test "reads never write, see only this person's accounts and keep unknown balances unknown" do
    before = Finance::BankAccount.maximum(:updated_at)
    usd = read("accounts.find", {"currency" => "USD"})
    names = usd.dig("data", "accounts").map { |a| a["name"] }
    assert_includes names, "Everyday"
    refute_includes names, "Travel"
    refute_includes response.body, "Secret"
    wallet = read("accounts.find", {"type" => "cash"}).dig("data", "accounts").find { |a| a["name"] == "Old wallet" }
    assert_nil wallet["balance"], "an unknown balance is reported as unknown, never 0"

    owed = read("accounts.liabilities")
    assert_equal "liabilities_total", owed.dig("summary", "code")
    assert_includes owed.to_json, "215.4"

    stale = read("accounts.stale").dig("data", "accounts").map { |a| a["name"] }
    assert_includes stale, "Sapphire", "a balance last confirmed in September is stale"
    refute_includes stale, "Everyday"
    assert_equal before, Finance::BankAccount.maximum(:updated_at)
  end

  # PWA-026: a mixed list nets what is owed against what is held (ledger-signed), never adds it. Same fixture and
  # figures as clients/universal/test/accountAssistant.test.ts "totals net a mixed list" (parity).
  test "find totals net liabilities against assets; liabilities totals what is owed" do
    usd = read("accounts.find").dig("data", "totals").find { |t| t["currency"] == "USD" }
    assert_equal({"currency" => "USD", "amount" => "984.60", "unknown" => 1, "count" => 3}, usd, "1200.00 held - 215.40 owed; the wallet stays unknown")
    cards = read("accounts.find", {"type" => "credit_card"}).dig("data", "totals")
    assert_equal [{"currency" => "USD", "amount" => "-215.40", "unknown" => 0, "count" => 1}], cards, "a card alone nets to a negative balance"
    owed = read("accounts.liabilities")
    assert_equal [{"currency" => "USD", "amount" => "215.40", "unknown" => 0, "count" => 1}], owed.dig("data", "totals")
  end

  test "possible duplicates are found by institution, type and last four digits" do
    account(@user, "BoA checking", "checking", 50, bank_name: "Bank of America", last4: "4821")
    found = read("accounts.duplicates")
    assert_equal "duplicates_found", found.dig("summary", "code")
    assert_includes found.to_json, "BoA checking"
  end

  # ---------- writes: confirmation, effect, undo ----------

  test "updating a balance needs confirmation, records an adjustment and can be undone exactly once" do
    post finance_command_execute_path, params: {protocol: "nlae/1", plan: plan("accounts.update_balance", {"account" => @checking.id.to_s, "balance" => money(8000)}), confirmation: {confirmed: false}}, as: :json
    refute_equal "succeeded", response.parsed_body["status"], "a write never runs without confirmation"

    previewed = preview("accounts.update_balance", {"account" => @checking.id.to_s, "balance" => money(8000)})
    change = previewed.dig("plan", "operations", 0)
    assert_equal [@checking.id.to_s, "1200.00", "8000.00"], [change.dig("target", "id"), change.dig("before", "balance"), change.dig("after", "balance")]
    result = run!("accounts.update_balance", {"account" => @checking.id.to_s, "balance" => money(8000)})
    assert_equal "balance_updated", result.dig("summary", "code")
    assert_equal BigDecimal(8000), shown_balance(@checking)

    assert_equal "succeeded", undo!(result)["status"]
    assert_equal BigDecimal(1200), shown_balance(@checking)
    assert_equal "undo_unavailable", undo!(result)["code"]
  end

  test "a liability balance is the amount owed, and a currency other than the account's is refused" do
    run!("accounts.update_balance", {"account" => @card.id.to_s, "balance" => money(300)})
    row = table_row(@card)
    assert_equal [-30_000, true], row.values_at(:balance, :liability), "stored negative, shown as 300 owed"
    refused = preview("accounts.update_balance", {"account" => @euro.id.to_s, "balance" => money(10, "USD")})
    refute refused["ok"]
    assert_equal "currency_mismatch", refused.dig("rejection", "summary", "code")
  end

  test "rename, reclassify and archive are reversible, and an asset cannot become a liability" do
    renamed = run!("accounts.rename", {"account" => @checking.id.to_s, "name" => "Daily"})
    assert_equal "Daily", @checking.reload.display_name
    assert_equal "succeeded", undo!(renamed)["status"]
    assert_equal "Everyday", @checking.reload.display_name

    retyped = run!("accounts.set_type", {"account" => @euro.id.to_s, "type" => "checking"})
    assert_equal "checking", @euro.reload.account_type
    undo!(retyped)
    assert_equal "savings", @euro.reload.account_type
    refused = preview("accounts.set_type", {"account" => @checking.id.to_s, "type" => "credit_card"})
    assert_equal "type_class_change", refused.dig("rejection", "summary", "code")

    archived = run!("accounts.archive", {"account" => @card.id.to_s})
    assert @card.reload.archived?
    undo!(archived)
    assert_not @card.reload.archived?
  end

  test "creating an account keeps its own currency, never invents a balance, and refuses duplicates" do
    result = run!("accounts.create", {"name" => "Yen wallet", "type" => "cash", "currency" => "JPY"})
    created = @user.finance_bank_accounts.find_by!(custom_name: "Yen wallet")
    assert_equal ["JPY", true], [created.currency, created.balance_pending]
    assert_equal "account_created", result.dig("summary", "code")
    assert_equal "succeeded", undo!(result)["status"]
    assert_nil @user.finance_bank_accounts.find_by(custom_name: "Yen wallet")

    duplicate = preview("accounts.create", {"type" => "checking", "institution" => "Bank of America", "last4" => "4821", "name" => "Everyday"})
    refute duplicate["ok"] && duplicate.dig("plan", "operations").present?, "an existing account is not created twice"
  end

  test "another person's account is never found, changed or used, and plans for another workspace are refused" do
    refused = preview("accounts.rename", {"account" => @foreign.id.to_s, "name" => "Mine"})
    refute refused["ok"]
    assert_equal "Secret", @foreign.reload.display_name
    post finance_command_preview_path, params: {plan: plan("accounts.find", {}, user: @other)}, as: :json
    assert_equal "scope_mismatch", response.parsed_body.dig("rejection", "code")
  end

  test "the page carries the assistant's endpoints and no AI endpoint when AI is unavailable" do
    get finance_accounts_path
    data = JSON.parse(css_select("#accounts-table").first["data-table"])
    assert_equal finance_command_preview_path, data.dig("endpoints", "preview")
    assert_equal finance_account_capture_path, data.dig("endpoints", "capture")
    assert_equal Finance::SmartCommand::Executor.tenant_for(@user), data.dig("command", "tenant")
    assert_nil data.dig("endpoints", "agent") unless data.dig("ai", "available")
    assert_select "script[src=?]", BilliePublicAssets.path("/accounts-table.js")
    assert_match(/\?v=[0-9a-f]{16}\z/, BilliePublicAssets.path("/accounts-table.js"))
    assert_select "h1", "Accounts & Assets"
  end

  # ---------- Billie AI (the fallback): structured, allow-listed tools that only propose ----------

  test "the accounts skill exposes only account tools, never writes, and its proposals run through Billie Command confirmation" do
    executor = Finance::SmartCommand::Executor.new(user: @user, urls: {pages: Hash.new("/app"), transactions: ->(_) { "/app/transactions" }},
      money: ->(amount) { amount.to_s }, category_label: ->(name) { name })
    tools = Ai::Tools.new(user: @user, executor: executor, skill: "billie-accounts")
    names = tools.definitions.pluck(:name)
    assert_includes names, "billie_command_account_update_balance"
    assert_includes names, "billie_command_text"
    assert_includes names, "billie_accounts_find"
    refute_includes names, "billie_accounts_update_balance", "SmartCommand writes are no longer offered to agents"
    refute names.any? { |n| n.start_with?("billie_transactions_", "billie_categories_", "billie_command_transaction", "billie_command_budget") }, names.inspect

    found = tools.call("billie_accounts_find", {"currency" => "USD"})
    assert_equal "succeeded", found[:status]
    refute_includes found.to_json, "Secret"

    proposed = tools.call("billie_command_account_update_balance", {"account" => @checking.name, "balance" => "950"})
    assert_equal "proposed", proposed[:status], proposed.inspect
    assert_equal BigDecimal(1200), shown_balance(@checking), "the model's tool call changed nothing"
    proposal = tools.proposals.sole
    post finance_billie_command_confirm_path(proposal[:execution_id]), params: {token: proposal[:token]}, as: :json
    assert_equal "command.completed", response.parsed_body["events"].last["event"], response.parsed_body.inspect
    assert_equal BigDecimal(950), shown_balance(@checking)

    refute_equal "proposed", tools.call("billie_command_account_rename", {"account" => @foreign.name, "name" => "Mine"})[:status], "another person's account is never found"
    assert_equal "invalid_arguments", tools.call("billie_command_account_archive", {"account" => @card.name, "sql" => "DROP"})[:error]
    assert_equal "unknown_tool", tools.call("eval", {})[:error]
  end

  private

  def table_row(account)
    get finance_accounts_path
    JSON.parse(css_select("#accounts-table").first["data-table"])["rows"].find { |r| r["id"] == account.id.to_s }.transform_keys(&:to_sym)
  end

  def shown_balance(account)
    balance = table_row(account)[:balance]
    balance && BigDecimal(balance.abs.to_s) / 100
  end
end
