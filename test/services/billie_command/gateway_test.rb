require "test_helper"

# BillieCommand::Gateway end to end on the real Finance services and the local test database.
# System 2 is replaced by a MOCKED interpreter that returns a fixed plan (no provider call): these tests
# cover what the server does with a plan, which is the part that must be safe whatever a model returns.
class BillieCommandGatewayTest < ActiveSupport::TestCase
  MockInterpreter = Struct.new(:plans, :calls) do
    def interpret(_input, cancel: nil)
      self.calls += 1
      plan = plans.is_a?(Array) ? plans.shift : plans
      BillieCommand::SystemTwo::Interpreter::Result.new(plan: plan, provider: "mock", model: "mock-model", prompt_version: BillieCommand::SystemTwo::PromptCompiler::VERSION,
        input_tokens: 100, output_tokens: 20, cost_micros: 7, cost_kind: "estimated", usage_event_ids: [], repaired: false, cached: false)
    end
  end

  URLS = ->(name, **params) { "/#{name}?#{params.to_query}" }

  setup do
    travel_to Time.zone.local(2026, 12, 1, 18)
    @user = create(:onboarded_user, usage_region: "US", time_zone: "Central Time (US & Canada)")
    @other = create(:onboarded_user, usage_region: "US", time_zone: "Central Time (US & Canada)")
    @chase = @user.finance_bank_accounts.create!(manual: true, name: "Chase Sapphire", account_type: "credit_card", currency: "USD")
    @bofa = @user.finance_bank_accounts.create!(manual: true, name: "BofA Checking", account_type: "checking", currency: "USD")
    @foreign = @other.finance_bank_accounts.create!(manual: true, name: "Other Chase", account_type: "credit_card", currency: "USD")
  end

  teardown { travel_back }

  def gateway(plans, user: @user)
    @mock = MockInterpreter.new(plans, 0)
    # System 2 pipeline tests: the MOCKED interpreter is the only route (System 1 has its own tests).
    BillieCommand::Gateway.new(user: user, urls: URLS, interpreter: ->(_u, _c) { @mock }, system_one: nil)
  end

  def body(input, client_plan: nil, request_id: SecureRandom.uuid, locale: "zh-CN")
    {"request_id" => request_id, "schema_version" => "1.0", "input" => input, "locale" => locale, "client" => "web", "context" => {"current_page" => "overview"}, "client_plan" => client_plan}.compact
  end

  def plan(intent, parameters = {}, kind: "plan")
    {"kind" => kind, "steps" => [{"intent" => intent, "parameters" => parameters}]}
  end

  def names(g) = g.events.log.map { |e| e[:event] }
  def last(g) = g.events.log.last

  def create_and_confirm(params, input: "午饭25刀")
    g = gateway(plan("transaction.create", params))
    g.interpret(body(input))
    event = last(g)
    assert_equal "command.confirmation_required", event[:event], event.inspect
    c = BillieCommand::Gateway.new(user: @user, urls: URLS)
    c.confirm(event[:execution_id], event[:payload]["token"])
    [event, c]
  end

  test "a quick expense is previewed, confirmed and saved through the Ledger with an audit event" do
    g = gateway(plan("transaction.create", {"amount" => "6.5", "currency" => "USD", "merchant" => "Starbucks", "account" => "acct_1", "date" => "today"}))
    g.interpret(body("午饭25刀"))
    event = last(g)
    card = event[:payload]["cards"].first
    assert_equal ["6.50", "USD", "Chase Sapphire", "2026-12-01", "expense"], card.values_at("amount", "currency", "account", "date", "transaction_type")
    assert_equal "confirm", event[:payload]["confirmation"]
    assert_equal 0, Finance::Transaction.where(user_id: @user.id).count, "nothing is written before confirmation"
    c = BillieCommand::Gateway.new(user: @user, urls: URLS)
    c.confirm(event[:execution_id], event[:payload]["token"])
    assert_equal %w[command.executing command.committed command.completed], names(c)
    entry = Finance::Transaction.find_by!(user_id: @user.id)
    assert_equal BigDecimal("-6.50"), entry.amount
    assert_equal @chase.id, entry.bank_account_id
    assert_equal "manual", entry.entry_origin
    assert Finance::AuditEvent.where(user_id: @user.id).exists?
    done = last(c)
    assert done[:payload][:committed]
    assert done[:payload][:undo][:token].present?
    record = BillieCommand::CommandRequest.find_by!(user_id: @user.id)
    assert_equal ["completed", "system2", "transaction.create", "confirmed"], record.values_at(:status, :route, :intent, :confirmation_outcome)
    assert_nil record.normalized_input, "raw input is not stored by default"
    assert_equal 5, record.input_length
  end

  test "relative dates come from the person's time zone, not the model" do
    travel_to Time.utc(2026, 12, 2, 3) # 21:00 on Dec 1 in Chicago
    create_and_confirm({"amount" => "20", "merchant" => "Uber", "account" => "acct_1", "date" => "yesterday"}, input: "昨天打车20美元")
    assert_equal Date.new(2026, 11, 30), Finance::Transaction.find_by!(user_id: @user.id).booked_on
  end

  test "a missing account is asked for inside the panel, then the answer continues the same command" do
    g = gateway(plan("transaction.create", {"amount" => "25", "currency" => "USD", "description" => "午饭"}))
    g.interpret(body("午饭25刀"))
    ask = last(g)
    assert_equal "command.clarification_required", ask[:event]
    field = ask[:payload][:fields].first
    assert_equal ["account", "account_missing"], field.values_at("field", "code")
    assert_equal [@chase.id.to_s, @bofa.id.to_s].sort, field["options"].map { |o| o["value"] }.sort
    refute field["options"].any? { |o| o["value"] == @foreign.id.to_s }
    c = BillieCommand::Gateway.new(user: @user, urls: URLS)
    c.clarify(ask[:execution_id], {"account" => @bofa.id.to_s, "amount" => "999"})
    confirm = last(c)
    assert_equal "command.confirmation_required", confirm[:event]
    card = confirm[:payload]["cards"].first
    assert_equal ["BofA Checking", "25.00"], card.values_at("account", "amount"), "only the asked field was taken from the answer"
    assert BillieCommand::CommandRequest.find_by!(user_id: @user.id).corrected
  end

  test "category clarification preserves the selected spelling through confirmation and posting" do
    names = ["Project Food", "Ｐｒｏｊｅｃｔ Ｆｏｏｄ"]
    names.each { |name| Finance::Category.create_for!(@user, name: name, kind: "expense") }
    names.each do |selected|
      g = gateway(plan("transaction.create", {"amount" => "12", "account" => "acct_1", "category_hint" => "project food"}))
      g.interpret(body("Record the project purchase"))
      question = last(g)
      assert_equal "command.clarification_required", question[:event]
      assert_equal names.sort, question[:payload][:fields].sole["options"].pluck("value").sort
      answer = BillieCommand::Gateway.new(user: @user, urls: URLS)
      answer.clarify(question[:execution_id], {"category_hint" => selected})
      preview = last(answer)
      assert_equal "command.confirmation_required", preview[:event]
      assert_equal selected, preview[:payload]["cards"].sole["category"]
      answer.confirm(preview[:execution_id], preview[:payload]["token"])
      assert_equal selected, @user.finance_transactions.order(:id).last.category
    end
  end

  test "an ambiguous account name is a choice, never a guess" do
    @user.finance_bank_accounts.create!(manual: true, name: "Chase Freedom", account_type: "credit_card", currency: "USD")
    g = gateway(plan("transaction.create", {"amount" => "12", "account" => "Chase"}))
    g.interpret(body("chase 12"))
    ask = last(g)
    assert_equal "command.clarification_required", ask[:event]
    assert_equal "account_ambiguous", ask[:payload][:fields].first["code"]
    assert_equal 2, ask[:payload][:fields].first["options"].size
  end

  test "another person's account id is not an option and cannot be answered into a plan" do
    g = gateway(plan("transaction.create", {"amount" => "12", "account" => @foreign.id.to_s}))
    g.interpret(body("12"))
    ask = last(g)
    assert_equal "command.clarification_required", ask[:event]
    c = BillieCommand::Gateway.new(user: @user, urls: URLS)
    c.clarify(ask[:execution_id], {"account" => @foreign.id.to_s})
    assert_equal "command.clarification_required", last(c)[:event]
    assert_equal 0, Finance::Transaction.count
  end

  test "a currency different from the account's is not silently converted" do
    g = gateway(plan("transaction.create", {"amount" => "200", "currency" => "CNY", "account" => "acct_1"}))
    g.interpret(body("人民币200元 chase"))
    ask = last(g)
    assert_equal "command.clarification_required", ask[:event]
    assert_equal "currency_mismatch", ask[:payload][:fields].first["code"]
  end

  test "double confirmation, retries and a replayed request id create exactly one record" do
    request_id = SecureRandom.uuid
    g = gateway(plan("transaction.create", {"amount" => "8", "account" => "acct_2"}))
    g.interpret(body("早餐8刀", request_id: request_id))
    event = last(g)
    2.times { BillieCommand::Gateway.new(user: @user, urls: URLS).confirm(event[:execution_id], event[:payload]["token"]) }
    again = gateway(plan("transaction.create", {"amount" => "8", "account" => "acct_2"}))
    again.interpret(body("早餐8刀", request_id: request_id))
    assert_equal 0, @mock.calls, "a seen request id is never interpreted again"
    assert_equal "command.completed", last(again)[:event]
    assert last(again)[:payload][:replayed]
    assert_equal 1, Finance::Transaction.where(user_id: @user.id).count
  end

  test "the same words typed again as a new command are a new expense" do
    2.times { create_and_confirm({"amount" => "8", "account" => "acct_2"}) }
    assert_equal 2, Finance::Transaction.where(user_id: @user.id).count
  end

  test "a wrong or missing token, an expired confirmation and another person's execution are refused" do
    g = gateway(plan("transaction.create", {"amount" => "8", "account" => "acct_2"}))
    g.interpret(body("早餐8刀"))
    event = last(g)
    c = BillieCommand::Gateway.new(user: @user, urls: URLS)
    c.confirm(event[:execution_id], "x" * 43)
    assert_equal "confirmation_invalid", last(c)[:params][:code]
    o = BillieCommand::Gateway.new(user: @other, urls: URLS)
    o.confirm(event[:execution_id], event[:payload]["token"])
    assert_equal "not_found", last(o)[:params][:code]
    travel 11.minutes
    late = BillieCommand::Gateway.new(user: @user, urls: URLS, now: Time.current)
    late.confirm(event[:execution_id], event[:payload]["token"])
    assert_equal "confirmation_expired", last(late)[:params][:code]
    assert_equal 0, Finance::Transaction.count
  end

  test "a plan whose records changed after the preview is shown again instead of executed" do
    entry = Finance::Ledger.new(@user).create(kind: "expense", amount: "20", account_id: @chase.id, booked_on: "2026-11-30", description: "Uber trip")
    g = gateway(plan("transaction.update", {"query" => "Uber", "date" => "yesterday", "new_amount" => "22"}))
    g.interpret(body("把昨天Uber改成22"))
    event = last(g)
    assert_equal "command.confirmation_required", event[:event]
    Finance::Ledger.new(@user).update(entry, note: "edited elsewhere")
    c = BillieCommand::Gateway.new(user: @user, urls: URLS)
    c.confirm(event[:execution_id], event[:payload]["token"])
    stale = last(c)
    assert_equal "command.confirmation_required", stale[:event]
    assert_equal "stale_preview", stale[:params][:code]
    assert_equal BigDecimal("-20"), entry.reload.amount
    BillieCommand::Gateway.new(user: @user, urls: URLS).confirm(stale[:execution_id], stale[:payload]["token"])
    assert_equal BigDecimal("-22"), entry.reload.amount
  end

  test "undo removes the created expense once, and refuses after a later edit" do
    _event, c = create_and_confirm({"amount" => "6.5", "account" => "acct_1"})
    token = last(c)[:payload][:undo][:token]
    u = BillieCommand::Gateway.new(user: @user, urls: URLS)
    u.undo(token)
    assert_equal "command.undone", last(u)[:event]
    assert_equal 0, Finance::Transaction.live.where(user_id: @user.id).count
    again = BillieCommand::Gateway.new(user: @user, urls: URLS)
    again.undo(token)
    assert_equal "undo_unavailable", last(again)[:params][:code]
    assert BillieCommand::CommandRequest.find_by!(user_id: @user.id).undone

    _event, c2 = create_and_confirm({"amount" => "7", "account" => "acct_1"})
    entry = Finance::Transaction.live.find_by!(user_id: @user.id)
    Finance::Ledger.new(@user).update(entry, note: "mine now")
    conflict = BillieCommand::Gateway.new(user: @user, urls: URLS)
    conflict.undo(last(c2)[:payload][:undo][:token])
    assert_equal "undo_conflict", last(conflict)[:params][:code]
    assert entry.reload.deleted_at.nil?, "a later edit is never overwritten"
  end

  test "another person cannot use an undo token" do
    _event, c = create_and_confirm({"amount" => "6.5", "account" => "acct_1"})
    o = BillieCommand::Gateway.new(user: @other, urls: URLS)
    o.undo(last(c)[:payload][:undo][:token])
    assert_equal "undo_unavailable", last(o)[:params][:code]
    assert_equal 1, Finance::Transaction.live.where(user_id: @user.id).count
  end

  test "a batch is one record per item, all committed together" do
    items = [{"amount" => "8", "description" => "早餐"}, {"amount" => "15", "description" => "午饭"}, {"amount" => "22", "description" => "打车"}]
    g = gateway(plan("transaction.batch_create", {"items" => items, "account" => "acct_2"}))
    g.interpret(body("早餐8刀，午饭15刀，打车22刀"))
    event = last(g)
    card = event[:payload]["cards"].first
    assert_equal ["batch", 3], card.values_at("type", "count")
    assert_equal [{"currency" => "USD", "amount" => "45.00"}], card["totals"]
    BillieCommand::Gateway.new(user: @user, urls: URLS).confirm(event[:execution_id], event[:payload]["token"])
    assert_equal [BigDecimal("-8"), BigDecimal("-15"), BigDecimal("-22")].sort, Finance::Transaction.where(user_id: @user.id).pluck(:amount).sort
  end

  test "a transfer is an internal two-leg record and is not counted as spending" do
    g = gateway(plan("transfer.create", {"amount" => "500", "currency" => "USD", "from_account" => "BofA", "to_account" => "Chase"}))
    g.interpret(body("从BOFA转500美元到Chase"))
    event = last(g)
    assert_equal "command.confirmation_required", event[:event], event.inspect
    assert event[:payload]["cards"].first["internal"]
    BillieCommand::Gateway.new(user: @user, urls: URLS).confirm(event[:execution_id], event[:payload]["token"])
    legs = Finance::Transaction.where(user_id: @user.id).order(:amount)
    assert_equal [BigDecimal("-500"), BigDecimal(500)], legs.pluck(:amount)
    q = gateway(plan("spending.query", {"period" => "this_month"}))
    q.interpret(body("这个月花了多少"))
    assert_equal "0.00", last(q)[:payload][:cards].first[:amount]
  end

  test "spending totals follow the dashboard rules and the trusted period" do
    ledger = Finance::Ledger.new(@user)
    ledger.create(kind: "expense", amount: "30", account_id: @bofa.id, booked_on: "2026-11-15", description: "Dinner", category: "Food & dining")
    ledger.create(kind: "expense", amount: "12.25", account_id: @bofa.id, booked_on: "2026-11-02", description: "Lunch", category: "Food & dining")
    ledger.create(kind: "expense", amount: "99", account_id: @bofa.id, booked_on: "2026-12-01", description: "Not last month", category: "Food & dining")
    Finance::Ledger.new(@other).create(kind: "expense", amount: "500", account_id: @foreign.id, booked_on: "2026-11-10", description: "Other", category: "Food & dining")
    g = gateway(plan("spending.query", {"category" => "Food & dining", "period" => "last_month"}))
    g.interpret(body("上个月餐饮花了多少钱？"))
    card = last(g)[:payload][:cards].first
    assert_equal ["42.25", 2, "2026-11-01", "2026-11-30"], [card[:amount], card[:count], card[:period][:from], card[:period][:to]]
    assert_equal "command.completed", last(g)[:event]
    assert_includes names(g), "command.executing"
  end

  test "a negated or unsupported command never mutates data" do
    g = gateway({"kind" => "unsupported", "steps" => [], "reason" => "negated"})
    g.interpret(body("不要记录这笔25美元的午饭。"))
    assert_equal "command.failed", last(g)[:event]
    assert_equal "unsupported", last(g)[:params][:code]
    assert_equal 0, Finance::Transaction.count
    assert_equal 0, BillieCommand::CommandExecution.count
  end

  test "an unregistered intent is refused before anything runs" do
    g = gateway(plan("sql.execute", {"query" => "DROP TABLE users"}))
    g.interpret(body("drop everything"))
    assert_equal "unsupported_command", last(g)[:params][:code]
    assert_equal 0, BillieCommand::CommandExecution.count
  end

  test "an ambiguous transaction is chosen by the person; another person's id never resolves" do
    ledger = Finance::Ledger.new(@user)
    first = ledger.create(kind: "expense", amount: "20", account_id: @chase.id, booked_on: "2026-11-30", description: "Uber trip")
    ledger.create(kind: "expense", amount: "31", account_id: @chase.id, booked_on: "2026-11-30", description: "Uber eats")
    theirs = Finance::Ledger.new(@other).create(kind: "expense", amount: "9", account_id: @foreign.id, booked_on: "2026-11-30", description: "Uber other")
    g = gateway(plan("transaction.delete", {"query" => "Uber", "date" => "yesterday"}))
    g.interpret(body("删除昨天的Uber"))
    ask = last(g)
    field = ask[:payload][:fields].first
    assert_equal ["transaction_id", "transaction_ambiguous", 2], [field["field"], field["code"], field["options"].size]
    other = BillieCommand::Gateway.new(user: @user, urls: URLS, system_one: nil)
    other.clarify(ask[:execution_id], {"transaction_id" => theirs.id.to_s})
    assert_equal "command.clarification_required", last(other)[:event]
    assert_nil theirs.reload.deleted_at
    pick = BillieCommand::Gateway.new(user: @user, urls: URLS, system_one: nil)
    pick.clarify(last(other)[:execution_id], {"transaction_id" => first.id.to_s})
    confirm = last(pick)
    assert_equal "command.confirmation_required", confirm[:event]
    BillieCommand::Gateway.new(user: @user, urls: URLS).confirm(confirm[:execution_id], confirm[:payload]["token"], acknowledged: true)
    refute_nil first.reload.deleted_at
  end

  test "command text, answers and previews are filtered from logs" do
    filter = ActiveSupport::ParameterFilter.new(Rails.application.config.filter_parameters)
    filtered = filter.filter("input" => "午饭25刀", "answers" => {"account" => "1"}, "token" => "t", "client_plan" => {"x" => 1}, "entities" => {"accounts" => []}, "request_id" => "keep")
    assert_equal "keep", filtered["request_id"]
    %w[input answers token client_plan entities].each { |key| assert_equal "[FILTERED]", filtered[key], key }
  end

  test "a delete needs an explicit acknowledgement and is undone by restoring" do
    entry = Finance::Ledger.new(@user).create(kind: "expense", amount: "20", account_id: @chase.id, booked_on: "2026-11-30", description: "Uber trip")
    g = gateway(plan("transaction.delete", {"query" => "Uber", "date" => "yesterday"}))
    g.interpret(body("删除昨天的Uber"))
    event = last(g)
    assert_equal ["explicit", "high"], event[:payload].values_at("confirmation", "risk")
    c = BillieCommand::Gateway.new(user: @user, urls: URLS)
    c.confirm(event[:execution_id], event[:payload]["token"])
    assert_equal "acknowledgement_required", last(c)[:params][:code]
    assert_nil entry.reload.deleted_at
    c2 = BillieCommand::Gateway.new(user: @user, urls: URLS)
    c2.confirm(event[:execution_id], event[:payload]["token"], acknowledged: true)
    refute_nil entry.reload.deleted_at
    BillieCommand::Gateway.new(user: @user, urls: URLS).undo(last(c2)[:payload][:undo][:token])
    assert_nil entry.reload.deleted_at
  end

  test "recategorize then ask: the change commits first, the question runs after it" do
    ledger = Finance::Ledger.new(@user)
    ledger.create(kind: "expense", amount: "18.40", account_id: @chase.id, booked_on: "2026-11-30", description: "Uber trip")
    steps = [{"intent" => "transaction.recategorize", "parameters" => {"query" => "Uber", "category" => "Transport", "period" => "yesterday"}},
      {"intent" => "spending.query", "parameters" => {"category" => "Transport", "period" => "this_month"}}]
    g = gateway({"kind" => "plan", "steps" => steps})
    g.interpret(body("把昨天的Uber归类为交通，然后告诉我本月交通花了多少钱。"))
    event = last(g)
    assert_equal "command.confirmation_required", event[:event], event.inspect
    c = BillieCommand::Gateway.new(user: @user, urls: URLS)
    c.confirm(event[:execution_id], event[:payload]["token"])
    cards = last(c)[:payload][:cards]
    assert_equal "Transport", Finance::Transaction.find_by!(user_id: @user.id).category
    assert_equal "spending.query", cards.last[:intent]
  end

  test "budgets are created once, updated in place and undone exactly" do
    g = gateway(plan("budget.create", {"amount" => "500", "category" => "Food & dining"}))
    g.interpret(body("餐饮预算500"))
    e = last(g)
    BillieCommand::Gateway.new(user: @user, urls: URLS).confirm(e[:execution_id], e[:payload]["token"])
    budget = @user.finance_budgets.sole
    assert_equal BigDecimal(500), budget.amount
    g2 = gateway(plan("budget.update", {"amount" => "650", "category" => "Food & dining"}))
    g2.interpret(body("餐饮预算改成650"))
    e2 = last(g2)
    c = BillieCommand::Gateway.new(user: @user, urls: URLS)
    c.confirm(e2[:execution_id], e2[:payload]["token"])
    assert_equal BigDecimal(650), budget.reload.amount
    BillieCommand::Gateway.new(user: @user, urls: URLS).undo(last(c)[:payload][:undo][:token])
    assert_equal BigDecimal(500), budget.reload.amount
    assert_equal 1, @user.finance_budgets.count
  end

  test "browser plans (System 1, client route) go through the same pipeline without any AI call" do
    client = {"protocol" => "nlae/1", "status" => "ready", "intent" => {"actionId" => "app.navigate"}, "arguments" => {"page" => {"value" => "categories"}}}
    g = gateway(nil)
    g.interpret(body("打开类别", client_plan: client))
    assert_equal 0, @mock.calls
    done = last(g)
    assert_equal ["command.completed", "navigation"], [done[:event], done[:payload][:cards].first[:type]]
    assert_equal "system1_client", BillieCommand::CommandRequest.last.route
  end

  test "a provider failure is reported plainly and nothing is executed" do
    g = BillieCommand::Gateway.new(user: @user, urls: URLS, system_one: nil, interpreter: ->(_u, _c) { Object.new.tap { |o| o.define_singleton_method(:interpret) { |*_a, **_k| raise Ai::Error, :unavailable } } })
    g.interpret(body("午饭25刀"))
    assert_equal ["command.failed", "ai_failed", false], [last(g)[:event], last(g)[:params][:code], last(g)[:payload][:committed]]
    assert_equal 0, Finance::Transaction.count
  end

  test "events are ordered, sequenced and carry no prompt or model text" do
    g = gateway(plan("net_worth.query"))
    g.interpret(body("我现在有多少净资产？"))
    assert_equal (1..g.events.log.size).to_a, g.events.log.map { |e| e[:sequence] }
    assert_equal %w[command.received intent.classified intent.resolving intent.resolved parameters.resolved command.executing command.completed], names(g)
    json = g.events.log.to_json
    refute_includes json, "financial command interpreter"
    refute_includes json, "mock-model"
  end

  test "malformed requests are refused" do
    g = gateway(nil)
    g.interpret({"request_id" => "nope", "schema_version" => "1.0", "input" => "x"})
    assert_equal "request_id", last(g)[:params][:code]
    g.interpret(body("x" * 600))
    assert_equal "input", last(g)[:params][:code]
  end

  # Recurring & Bills (docs/architecture/recurring-bills-redesign.md): the registered recurring.*
  # commands through the full preview/confirm/execute/audit/undo pipeline, in English and in
  # Chinese input (System 2 is mocked either way, same as every other command above; what is under
  # test is the deterministic pipeline, not live language understanding).

  test "recurring.create is previewed, confirmed, audited and undone (English input)" do
    g = gateway(plan("recurring.create", {"kind" => "expense", "amount" => "1500", "account" => "acct_2",
      "category_hint" => "Rent", "frequency" => "monthly", "start_on" => "2026-12-01", "name" => "Rent"}))
    g.interpret(body("Add a recurring $1500 rent payment every month from BofA", locale: "en"))
    event = last(g)
    assert_equal "command.confirmation_required", event[:event], event.inspect
    card = event[:payload]["cards"].first
    assert_equal ["create", "Rent", "monthly"], card.values_at("type", "label", "fields").then { |type, label, fields| [type, label, fields.find { |f| f["field"] == "frequency" }["value"]] }
    assert_equal 0, Finance::RecurringRule.where(user_id: @user.id).count, "nothing is written before confirmation"
    c = BillieCommand::Gateway.new(user: @user, urls: URLS)
    c.confirm(event[:execution_id], event[:payload]["token"])
    assert_equal %w[command.executing command.committed command.completed], names(c)
    rule = Finance::RecurringRule.find_by!(user_id: @user.id, name: "Rent")
    assert_equal ["expense", @bofa.id, "1500.00"], rule.template.values_at("kind", "account_id", "amount")
    assert Finance::AuditEvent.where(user_id: @user.id, action: "create").exists?
    undo_token = last(c)[:payload][:undo][:token]
    assert undo_token.present?
    BillieCommand::Gateway.new(user: @user, urls: URLS).undo(undo_token)
    assert_nil Finance::RecurringRule.find_by(id: rule.id)
  end

  test "recurring.pause then recurring.resume toggle a schedule through the gateway (Chinese input)" do
    rule = @user.finance_recurring_rules.create!(name: "Gym", frequency: "monthly", interval: 1, start_on: Date.new(2026, 11, 1),
      template: {"kind" => "expense", "amount" => "40.00", "account_id" => @chase.id})
    g = gateway(plan("recurring.pause", {"rule" => "Gym"}))
    g.interpret(body("暂停我的健身房会员"))
    pause_event = last(g)
    assert_equal "command.confirmation_required", pause_event[:event]
    c1 = BillieCommand::Gateway.new(user: @user, urls: URLS)
    c1.confirm(pause_event[:execution_id], pause_event[:payload]["token"])
    assert rule.reload.paused
    assert Finance::AuditEvent.where(user_id: @user.id, action: "update").exists?

    g2 = gateway(plan("recurring.resume", {"rule" => "Gym"}))
    g2.interpret(body("恢复我的健身房会员"))
    resume_event = last(g2)
    c2 = BillieCommand::Gateway.new(user: @user, urls: URLS)
    c2.confirm(resume_event[:execution_id], resume_event[:payload]["token"])
    assert_not rule.reload.paused
  end

  test "recurring.skip advances the schedule and recurring.confirm posts exactly once, idempotently (through the gateway)" do
    rule = @user.finance_recurring_rules.create!(name: "Paycheck", frequency: "monthly", interval: 1, start_on: Date.new(2026, 11, 1),
      template: {"kind" => "income", "amount" => "4000.00", "account_id" => @bofa.id})
    skip_g = gateway(plan("recurring.skip", {"rule" => "Paycheck"}))
    skip_g.interpret(body("skip my next paycheck entry", locale: "en"))
    skip_event = last(skip_g)
    before_next_on = rule.next_on
    BillieCommand::Gateway.new(user: @user, urls: URLS).confirm(skip_event[:execution_id], skip_event[:payload]["token"])
    assert_not_equal before_next_on, rule.reload.next_on
    assert_equal 0, Finance::Transaction.where(user_id: @user.id, recurring_rule_id: rule.id).count

    confirm_g = gateway(plan("recurring.confirm", {"rule" => "Paycheck"}))
    confirm_g.interpret(body("确认收到工资了"))
    confirm_event = last(confirm_g)
    assert_equal "command.confirmation_required", confirm_event[:event]
    assert_equal "unavailable", confirm_event[:payload]["undo"]
    c = BillieCommand::Gateway.new(user: @user, urls: URLS)
    c.confirm(confirm_event[:execution_id], confirm_event[:payload]["token"])
    assert_equal 1, Finance::Transaction.where(user_id: @user.id, recurring_rule_id: rule.id).count
    assert_nil last(c)[:payload][:undo], "recurring.confirm has no undo: posting is reconciled against statements, not reversed here"

    # A second confirm attempt for the same rule, after the due occurrence was already posted, is refused
    # (idempotent even when the NL command is repeated verbatim), not a duplicate transaction.
    again = gateway(plan("recurring.confirm", {"rule" => "Paycheck"}))
    again.interpret(body("确认收到工资了"))
    assert_equal "command.failed", last(again)[:event]
    assert_equal 1, Finance::Transaction.where(user_id: @user.id, recurring_rule_id: rule.id).count
  end

  test "recurring.update changes the amount through the gateway and undo restores it" do
    rule = @user.finance_recurring_rules.create!(name: "Internet", frequency: "monthly", interval: 1, start_on: Date.new(2026, 12, 1),
      template: {"kind" => "expense", "amount" => "60.00", "account_id" => @chase.id})
    g = gateway(plan("recurring.update", {"rule" => "Internet", "new_amount" => "65.00"}))
    g.interpret(body("change my internet bill to $65", locale: "en"))
    event = last(g)
    c = BillieCommand::Gateway.new(user: @user, urls: URLS)
    c.confirm(event[:execution_id], event[:payload]["token"])
    assert_equal "65.00", rule.reload.template["amount"]
    BillieCommand::Gateway.new(user: @user, urls: URLS).undo(last(c)[:payload][:undo][:token])
    assert_equal "60.00", rule.reload.template["amount"]
  end
end
