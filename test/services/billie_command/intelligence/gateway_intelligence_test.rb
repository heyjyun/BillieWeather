require "test_helper"

# NL2Answer / NL2Action through BillieCommand::Gateway on the real Finance services and the local test
# database. The deterministic Intent Router decides; System 2 is a MOCK that fails the test if it is ever
# called (no provider, no commercial API).
class BillieCommandGatewayIntelligenceTest < ActiveSupport::TestCase
  REGRESSION = "招商银行有一个储蓄卡现在余额是338950.46，一个人民币信用卡和一个美元信用卡，有些美元它自动结算成人民币，信用卡里面是共享一个账户，我只能看到每月账单和可用额度，实际欠款不知道咋说，因为每个月有分期付款，总额度是170,000，可用额度是99251.3。"
  URLS = ->(name, **params) { "/#{name}?#{params.to_query}" }

  class NoModel
    def interpret(*) = raise("System 2 must not be called for a request the router understood")
  end

  setup do
    travel_to Time.zone.local(2026, 12, 2, 10)
    @user = create(:onboarded_user, usage_region: "US", time_zone: "Central Time (US & Canada)")
    @other = create(:onboarded_user, usage_region: "US", time_zone: "Central Time (US & Canada)")
    @bofa = @user.finance_bank_accounts.create!(manual: true, name: "BofA Checking", account_type: "checking", currency: "USD")
  end

  teardown { travel_back }

  def gateway(user: @user) = BillieCommand::Gateway.new(user: user, urls: URLS, interpreter: ->(_u, _c) { NoModel.new })

  def body(input, page: "accounts", locale: "en")
    {"request_id" => SecureRandom.uuid, "schema_version" => "1.0", "input" => input, "locale" => locale, "client" => "web", "context" => {"current_page" => page}}
  end

  def preview(input, **options)
    g = gateway
    g.interpret(body(input, **options))
    [g, g.events.log.last]
  end

  def confirm(event, edits: nil, user: @user)
    c = gateway(user: user)
    c.confirm(event[:execution_id], event[:payload]["token"], edits: edits)
    c.events.log.last
  end

  def accounts = @user.finance_bank_accounts.where.not(id: @bofa.id).order(:id)

  test "regression: the account description becomes an editable account.create_batch preview, never a liabilities query" do
    g, event = preview(REGRESSION)
    classified = g.events.log.find { |e| e[:event] == "intent.classified" }
    assert_equal ["ACTION", "account.create_batch"], classified[:params].values_at(:kind, :operation)
    assert_equal "command.confirmation_required", event[:event], event.inspect
    card = event[:payload]["cards"].first
    assert_equal ["account_batch", "account.create_batch", 2, 1], card.values_at("type", "intent", "accounts", "liabilities")
    items = card["items"]
    assert_equal %w[account credit_facility payment_instrument payment_instrument], items.map { |i| i["entity"] }
    facility = items[1]["fields"]
    assert_equal ["170000.00", "99251.30", "70748.70", nil], %w[credit_limit available_credit utilized_credit outstanding_balance].map { |f| facility.dig(f, "value") }
    assert_equal ["derived", false], [facility.dig("utilized_credit", "state"), facility.dig("utilized_credit", "editable")]
    assert_equal "unknown", facility.dig("outstanding_balance", "state")
    assert_equal({"currency" => "CNY", "mode" => "partial"}, items[3]["settles"])
    refute_includes event[:payload].to_json, "liabilities_none"
    assert_equal 0, accounts.count, "nothing is written before confirmation"
  end

  test "regression end to end: edits are applied, ONE liability is saved with its cards, unknowns stay unknown, and it reads back" do
    _g, event = preview(REGRESSION)
    done = confirm(event, edits: [{"ref" => "op2", "field" => "available_credit", "value" => "100000"}, {"ref" => "op1", "field" => "name", "value" => "CMB Everyday"}])
    assert_equal "command.completed", done[:event], done.inspect
    assert_equal true, done[:payload][:committed]
    saved = accounts.to_a
    assert_equal %w[savings credit_card], saved.map(&:account_type)
    savings, credit = saved
    assert_equal ["CMB Everyday", "CNY", BigDecimal("338950.46"), Date.new(2026, 12, 2), false], [savings.name, savings.currency, savings.opening_balance, savings.opening_balance_on, savings.balance_pending]
    assert_equal ["CNY", BigDecimal("170000"), true, "China Merchants Bank"], [credit.currency, credit.credit_limit, credit.balance_pending, credit.bank_name]
    assert_equal 1, @user.finance_bank_accounts.where(account_type: "credit_card").count, "two cards on one line are one liability"
    assert_nil credit.note, "facts are structured records, not note text"
    profile = Finance::CreditFacilityProfile.find_by!(bank_account_id: credit.id)
    assert_equal [true, BigDecimal("100000"), Date.new(2026, 12, 2), BigDecimal("70000"), "unknown", "present"],
      [profile.shared, profile.available_credit, profile.available_credit_on, profile.utilized_credit, profile.outstanding_status, profile.installment_status]
    links = profile.instrument_links.order(:id).includes(:payment_instrument)
    assert_equal [["CNY", nil, nil], ["USD", "CNY", "partial"]], links.map { |l| [l.currency_code, l.settles_into_currency, l.settlement_mode] }
    assert_equal [credit.id, credit.id], links.map { |l| l.payment_instrument.bank_account_id }, "both cards draw on the one line"
    assert_equal [["CNY", "primary"], ["USD", "user"]], credit.currency_ledgers.order(:currency_code).pluck(:currency_code, :origin)
    assert_equal 0, Finance::CreditFacilityProfile.where(bank_account_id: savings.id).count
    # Persistence after refresh: a new request reads the same records; the unknown balance is not 0.
    balances = Finance::BankAccount.balances_for(@user.reload)
    assert_equal BigDecimal("338950.46"), balances[savings.id]
    assert_nil balances[credit.id]
    execution = BillieCommand::CommandExecution.find(event[:execution_id])
    assert_equal ["completed", true], [execution.status, execution.plan["edited"]]
    assert Finance::AuditEvent.where(user_id: @user.id, action: "create").count >= 2
    sample = BillieCommand::Sample.where(user_id: @user.id, source: "correction").last
    assert_equal({"edited_fields" => %w[available_credit name], "deselected" => [], "intent_kind" => "action"}, sample&.label&.dig("feedback"))
    refute_includes sample.to_json, "338950"
    assert_equal 0, BillieCommand::Sample.where(scope: "global", source: "correction").count, "edits are personal learning only"
  end

  test "a duplicate submission replays and creates nothing twice; undo removes the batch" do
    _g, event = preview(REGRESSION)
    first = confirm(event)
    again = confirm(event)
    assert_equal true, again[:payload][:replayed]
    assert_equal 2, accounts.count
    token = first[:payload][:undo][:token]
    undo = gateway
    undo.undo(token)
    assert_equal "command.undone", undo.events.log.last[:event], undo.events.log.last.inspect
    assert_equal 0, accounts.count
    assert_equal 0, Finance::CreditFacilityProfile.where(user_id: @user.id).count
    assert_equal 0, Finance::CreditFacilityInstrument.where(user_id: @user.id).count
    assert_equal 0, Finance::PaymentInstrument.where(user_id: @user.id).count
  end

  test "selective confirmation: deselecting the credit line deselects its cards; only the savings account is saved" do
    _g, event = preview(REGRESSION)
    done = confirm(event, edits: [{"ref" => "op2", "selected" => false}])
    assert_equal "command.completed", done[:event], done.inspect
    assert_equal %w[savings], accounts.map(&:account_type)
  end

  test "an invalid edit is refused and rolls everything back" do
    _g, event = preview(REGRESSION)
    failed = confirm(event, edits: [{"ref" => "op2", "field" => "available_credit", "value" => "200000"}])
    assert_equal "command.failed", failed[:event]
    assert_equal "available_exceeds_limit", failed[:params][:code]
    assert_equal false, failed[:payload][:committed]
    assert_equal 0, accounts.count
    assert_equal 0, Finance::CommandExecution.where(user_id: @user.id).count
  end

  test "edits outside the plan are refused" do
    _g, event = preview(REGRESSION)
    failed = confirm(event, edits: [{"ref" => "op9", "field" => "name", "value" => "x"}])
    assert_equal ["command.failed", "edits_invalid"], [failed[:event], failed[:params][:code]]
    assert_equal 0, accounts.count
  end

  test "another person cannot confirm the plan" do
    _g, event = preview(REGRESSION)
    failed = confirm(event, user: @other)
    assert_equal ["command.failed", "not_found"], [failed[:event], failed[:params][:code]]
    assert_equal 0, accounts.count
    assert_equal 0, @other.finance_bank_accounts.count
  end

  test "an account that already exists is proposed deselected" do
    @user.finance_bank_accounts.create!(manual: true, name: "China Merchants Bank Savings account", account_type: "savings", currency: "CNY")
    _g, event = preview(REGRESSION)
    items = event[:payload]["cards"].first["items"]
    assert_equal [false, true, true, true], items.map { |i| i["selected"] }
  end

  test "an explicit question in the accounts page stays a question (ANSWER)" do
    @user.finance_bank_accounts.create!(manual: true, name: "Chase Sapphire", account_type: "credit_card", currency: "USD", opening_balance: BigDecimal("-120.50"))
    g, event = preview("How much do I owe on my credit cards?")
    assert_equal "ANSWER", g.events.log.find { |e| e[:event] == "intent.classified" }[:params][:kind]
    assert_equal "command.completed", event[:event], event.inspect
    card = event[:payload][:cards].first
    assert_equal ["accounts_credit_card", 1, "120.50"], [card[:metric], card[:count], card[:items].first[:amount]]
    assert_equal false, event[:payload][:committed]
  end

  test "hybrid with an account description: the question is answered and the accounts are previewed" do
    _g, event = preview("我有一个建设银行储蓄卡余额是2000。我现在的净资产是多少？", locale: "zh-CN")
    assert_equal "command.confirmation_required", event[:event], event.inspect
    assert_equal "net_worth.query", event[:payload]["answers"].first[:intent]
    assert_equal ["account"], event[:payload]["cards"].first["items"].map { |i| i["entity"] }
  end

  test "a bare description on the command bar asks a focused question" do
    _g, event = preview("我有一个储蓄卡", page: "overview")
    assert_equal "command.clarification_required", event[:event]
    assert_equal "intent_create_or_query", event[:params][:question]
  end

  test "hybrid: the spending question is answered first, then the budget change is previewed and applied after confirmation" do
    ledger = Finance::Ledger.new(@user)
    ledger.create(kind: "expense", amount: "300", account_id: @bofa.id, booked_on: "2026-11-15", description: "Dinner", category: "Food & dining")
    ledger.create(kind: "expense", amount: "100", account_id: @bofa.id, booked_on: "2026-11-20", description: "Lunch", category: "Food & dining")
    g, event = preview("上个月餐饮花了多少钱？下个月餐饮预算减少10%", page: "overview", locale: "zh-CN")
    assert_equal "HYBRID", g.events.log.find { |e| e[:event] == "intent.classified" }[:params][:kind]
    assert_equal "command.confirmation_required", event[:event], event.inspect
    answer = event[:payload]["answers"].first
    assert_equal ["spending", "400.00"], answer.values_at(:metric, :amount)
    change = event[:payload]["cards"].first
    assert_equal ["budget", "360.00"], [change["entity"], change["changes"].first["after"]]
    assert_equal "spending.query", change.dig("basis", "source")
    assert_equal 0, @user.finance_budgets.count, "the change waits for confirmation"
    confirm(event)
    assert_equal BigDecimal("360"), @user.finance_budgets.find_by!(category: "Food & dining").amount
  end

  test "a current-month spending question cannot supply a previous-month budget basis" do
    @user.finance_transactions.create!(bank_account: @bofa, entry_origin: "manual", kind: "expense",
      amount: "-400.00", booked_on: "2026-11-20", description: "Lunch", category: "Food & dining")
    _gateway, event = preview("这个月餐饮花了多少钱？下个月餐饮预算减少10%", page: "overview", locale: "zh-CN")
    assert_equal "command.clarification_required", event[:event]
    assert_empty @user.finance_budgets
  end

  test "hybrid: an existing budget is reduced by the percentage, decimal-safe" do
    @user.finance_budgets.create!(period: "month", category: "Food & dining", amount: BigDecimal("333.33"))
    _g, event = preview("上个月餐饮花了多少钱？下个月餐饮预算减少10%", page: "overview", locale: "zh-CN")
    assert_equal "300.00", event[:payload]["cards"].first["changes"].first["after"]
    confirm(event)
    assert_equal BigDecimal("300"), @user.finance_budgets.find_by!(category: "Food & dining").amount
  end
end
