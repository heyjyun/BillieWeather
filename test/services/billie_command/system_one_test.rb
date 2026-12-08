require "test_helper"

# Phase 6: System 1 on the server (no AI provider is called anywhere in this file), the Intelligent Router,
# account eligibility, personalization, and command retention safety.
class BillieCommandSystemOneTest < ActiveSupport::TestCase
  URLS = ->(name, **params) { "/#{name}?#{params.to_query}" }
  NO_AI = ->(_u, _c) { raise "System 2 must not be called" }

  setup do
    travel_to Time.zone.local(2026, 12, 1, 12)
    @user = create(:onboarded_user, usage_region: "US", time_zone: "Central Time (US & Canada)")
    @other = create(:onboarded_user, usage_region: "US")
    @chase = @user.finance_bank_accounts.create!(manual: true, name: "Chase Sapphire", account_type: "credit_card", currency: "USD")
    @bofa = @user.finance_bank_accounts.create!(manual: true, name: "BofA Checking", account_type: "checking", currency: "USD")
    @mortgage = @user.finance_bank_accounts.create!(manual: true, name: "Home mortgage", account_type: "loan", currency: "USD")
  end

  teardown { travel_back }

  def parse(text, user: @user)
    context = BillieCommand::ContextBuilder.new(user).build(locale: "zh-CN")
    BillieCommand::SystemOne::Parser.new(user: user, context: context).parse(BillieCommand::Normalizer.call(text))
  end

  def step(text) = parse(text).plan&.dig("steps", 0)

  def gateway(user: @user) = BillieCommand::Gateway.new(user: user, urls: URLS, interpreter: NO_AI)

  def command(text, user: @user)
    g = gateway(user: user)
    g.interpret({"request_id" => SecureRandom.uuid, "schema_version" => "1.0", "input" => text, "locale" => "zh-CN"})
    g.events.log.last
  end

  # ---------- Layer 1–3: the spec's examples, understood locally ----------

  test "merchant aliases respect distinct Latin names while preserving recognized names across scripts" do
    {"Spent $12 at Huberman" => "Huberman", "Spent $12 at Targeting" => "Targeting",
     "Spent $12 at UBER" => "Uber", "今天星巴克花了12美元" => "Starbucks"}.each do |input, merchant|
      parsed = step(input)
      assert_equal "transaction.create", parsed&.fetch("intent"), input
      assert_equal merchant, parsed.dig("parameters", "merchant"), input
    end
  end

  test "everyday commands from the specification are understood without AI" do
    {
      "午饭25刀" => ["transaction.create", {"amount" => "25.00", "currency" => "USD", "transaction_type" => "expense"}],
      "今天星巴克花了6.5美元，用Chase信用卡" => ["transaction.create", {"amount" => "6.50", "currency" => "USD", "merchant" => "Starbucks", "account" => @chase.id.to_s, "date" => "today"}],
      "昨天打车花了20美元" => ["transaction.create", {"amount" => "20.00", "date" => "yesterday"}],
      "Lunch $25" => ["transaction.create", {"amount" => "25.00", "currency" => "USD"}],
      "Coffee 7.50" => ["transaction.create", {"amount" => "7.50"}],
      "今天收到工资5000美元" => ["transaction.create", {"transaction_type" => "income", "amount" => "5000.00"}],
      "上个月餐饮花了多少钱？" => ["spending.query", {"period" => "last_month", "category" => "Food & dining"}],
      "How much did I spend last month?" => ["spending.query", {"period" => "last_month"}],
      "Compare my spending over the last three months." => ["spending.query", {"period" => "last_3_months", "group_by" => "month"}],
      "过去30天花了多少" => ["spending.query", {"period" => "last_30_days"}],
      "我现在有多少净资产？" => ["net_worth.query", {}],
      "Show my credit card balances." => ["account.query", {"account_type" => "credit_card"}],
      "从BOFA转500美元到Chase" => ["transfer.create", {"amount" => "500.00", "from_account" => "bofa", "to_account" => "chase"}],
      "把昨天的Uber归类为交通" => ["transaction.recategorize", {"query" => "uber", "category" => "Transport", "period" => "yesterday"}],
      "Move yesterday's Uber transaction to Transport." => ["transaction.recategorize", {"query" => "uber", "category" => "Transport"}],
      "下个月餐饮预算设为500美元" => ["budget.create", {"amount" => "500.00"}],
      "打开固定资产管理" => ["navigation.open", {"page" => "fixed_assets"}],
      "未来90天会不会出现现金短缺？" => ["forecast.run", {"days" => "90"}],
      "早餐8刀，午饭15刀，打车22刀。" => ["transaction.batch_create", {}],
      "人民币200元 午饭" => ["transaction.create", {"currency" => "CNY", "amount" => "200.00"}]
    }.each do |text, (intent, params)|
      found = step(text)
      assert found, "#{text}: no plan"
      assert_equal intent, found["intent"], text
      params.each { |key, value| assert_equal value, found["parameters"][key], "#{text}: #{key}" }
    end
    assert_equal 3, step("早餐8刀，午饭15刀，打车22刀。")["parameters"]["items"].size, "a batch is never merged"
  end

  test "negated and hypothetical actions are answered locally and never become a plan" do
    %w[不要记录这笔25美元的午饭。 如果我花了100美元买鞋 别记这笔午饭30刀].each do |text|
      result = parse(text)
      assert result.no_action?, text
      assert_equal "unsupported", result.plan["kind"]
    end
    ["Don't add a $25 lunch", "if I spent $40 on dinner"].each { |text| assert parse(text).no_action?, text }
  end

  test "questions, quotes, corrections and multi-step commands are not turned into entries" do
    ["星巴克6美元贵吗？", "\"午饭25刀\"这个怎么记", "不对，是30", "把昨天的Uber归类为交通，然后告诉我本月交通花了多少钱。"].each do |text|
      result = parse(text)
      refute result.plan? && BillieCommand::Registry.fetch(result.plan.dig("steps", 0, "intent"))&.mutation?, "#{text} must not plan a change"
    end
  end

  # Since fixed_asset.create is registered (BillieCommand::FixedAssetCommands), an asset sentence is an asset, never an
  # expense; it is still only a preview the person confirms.
  test "an asset sentence plans fixed_asset.create, never a transaction" do
    ["添加一套价值50万美元的房产", "add a house worth $500,000"].each do |text|
      assert_equal "fixed_asset.create", parse(text).plan&.dig("steps", 0, "intent"), text
    end
    ["如果我买一套价值50万美元的房子", "不要添加价值3万美元的汽车"].each { |text| refute_equal "fixed_asset.create", parse(text).plan&.dig("steps", 0, "intent"), text }
  end

  test "numbers that are not money are not amounts" do
    f = BillieCommand::SystemOne::Extractor.new.call("用尾号1234的卡 未来90天 2026-11-30 3次")
    assert_empty f.amounts
    f = BillieCommand::SystemOne::Extractor.new.call("1,234.56美元")
    assert_equal BigDecimal("1234.56"), f.amount.value
    assert_equal BigDecimal(500000), BillieCommand::SystemOne::Extractor.new.call("50万").amount.value
  end

  test "rule definitions are data: regexes, unknown keys, unregistered intents and unsafe mutation rules are refused" do
    invalid = [
      {rule_key: "x_rule", intent: "sql.execute"},
      {rule_key: "x_rule", intent: "spending.query", pattern: "(a+)+$"},
      {rule_key: "x_rule", intent: "spending.query", emit: {query: "$`rm -rf`"}},
      {rule_key: "x_rule", intent: "transaction.create", require: ["single_amount"], forbid: ["question"]},
      {rule_key: "x_rule", intent: "spending.query", any_keywords: ["x" * 41]}
    ]
    invalid.each { |raw| assert_raises(BillieCommand::SystemOne::RuleDefinition::Invalid, raw.inspect) { BillieCommand::SystemOne::RuleDefinition.validate!(raw) } }
    assert BillieCommand::Learning::RuleRegistry.seed_definitions.size >= 15
  end

  test "seed rules are synced once, versioned, and a changed seed becomes a new version" do
    assert_operator BillieCommand::Learning::RuleRegistry.sync_seed!, :>, 10
    assert_equal 0, BillieCommand::Learning::RuleRegistry.sync_seed!, "idempotent"
    rule = BillieCommand::Rule.find_by!(rule_key: "spending_query", status: "active")
    assert_equal 1, rule.version
    assert_equal ["activated"], rule.events.pluck(:action)
    assert BillieCommand::Learning::RuleRegistry.active.any? { |loaded| loaded.definition["rule_key"] == "spending_query" }
  end

  test "a disabled rule stops matching without a redeploy" do
    BillieCommand::Learning::RuleRegistry.sync_seed!
    BillieCommand::Rule.where(rule_key: "net_worth_query").update_all(status: "disabled", updated_at: Time.current + 1)
    BillieCommand::Learning::RuleRegistry.invalidate!
    refute_equal "net_worth.query", step("我现在有多少净资产？")&.dig("intent").then { |i| (parse("我现在有多少净资产？").layer == "rule") ? i : nil }
  ensure
    BillieCommand::Learning::RuleRegistry.invalidate!
  end

  # ---------- the router ----------

  test "locally understood commands never call System 2 and run through the same pipeline" do
    event = command("午饭25刀")
    assert_equal "command.clarification_required", event[:event], "two spending accounts: ask which"
    record = BillieCommand::CommandRequest.last
    assert_equal ["system1_server", "expense_quick_entry", "1"], [record.route, record.rule_id, record.rule_version]
    assert_nil record.provider
    assert_equal "command.completed", command("上个月餐饮花了多少钱？")[:event]
  end

  test "a negated action is refused locally; nothing is executed or sent to AI" do
    event = command("不要记录这笔25美元的午饭。")
    assert_equal ["command.failed", "unsupported"], [event[:event], event[:params][:code]]
    assert_equal "guard:negated", BillieCommand::CommandRequest.last.rule_id
    assert_equal 0, BillieCommand::CommandExecution.count
  end

  test "with every AI provider down, local commands still work and the rest fail plainly" do
    down = ->(_u, _c) { Object.new.tap { |o| o.define_singleton_method(:interpret) { |*_a, **_k| raise Ai::Error, :unavailable } } }
    g = BillieCommand::Gateway.new(user: @user, urls: URLS, interpreter: down)
    g.interpret({"request_id" => SecureRandom.uuid, "schema_version" => "1.0", "input" => "How much did I spend last month?"})
    assert_equal "command.completed", g.events.log.last[:event]
    g2 = BillieCommand::Gateway.new(user: @user, urls: URLS, interpreter: down)
    g2.interpret({"request_id" => SecureRandom.uuid, "schema_version" => "1.0", "input" => "tell me something interesting about my money"})
    assert_equal ["command.failed", "ai_failed", false], [g2.events.log.last[:event], g2.events.log.last[:params][:code], g2.events.log.last[:payload][:committed]]
  end

  # ---------- account eligibility ----------

  test "a suffix and an institution must refer to the same active owned account" do
    @chase.update!(last4: "7314")
    @bofa.update!(last4: "6128")
    resolver = BillieCommand::Execution::EntityResolver.new(@user, BillieCommand::ContextBuilder.new(@user).build(locale: "en"))
    assert_equal :missing, resolver.account("Chase ending in 6128").status
    assert_equal @chase, resolver.account("Chase ending in 7314").value
    assert_equal @chase, resolver.account("尾號７３１４的卡").value
    @bofa.update!(last4: "7314")
    resolver = BillieCommand::Execution::EntityResolver.new(@user, BillieCommand::ContextBuilder.new(@user).build(locale: "en"))
    assert_equal :ambiguous, resolver.account("card ending in 7314").status
    assert_equal @bofa, resolver.account("BofA ending in 7314").value
  end

  test "the parser distinguishes spending amounts from suffixes and asks before choosing between two suffixes" do
    @chase.update!(last4: "7314")
    @bofa.update!(last4: "6128")
    endings = BillieCommand::Execution::EntityResolver::ACCOUNT_ENDING
    refute_match endings, "spending 7314"
    assert_equal "7314", "card last four digits 7314"[endings, 1]
    assert_equal @chase.id.to_s, step("午饭25刀，用尾碼7314的卡").dig("parameters", "account")
    punctuated = step("午饭25刀，用尾号：7314的卡").fetch("parameters")
    assert_equal ["25.00", @chase.id.to_s], punctuated.values_at("amount", "account")
    event = command("午饭25刀，用尾号7314或尾号6128的卡")
    assert_equal "command.clarification_required", event[:event]
    assert_includes event[:payload][:fields].pluck("field"), "account"
    assert_empty @user.finance_transactions
  end

  test "an unresolved explicit card suffix cannot be silently replaced by the confirmed expense default" do
    @chase.update!(last4: "7314")
    @bofa.update!(last4: "6128")
    BillieCommand::Preference.create!(user: @user, kind: "default_account", key: "expense", value: @bofa.id.to_s, status: "confirmed", provenance: "explicit")
    event = command("午饭25刀，用Chase尾号6128的信用卡")
    assert_equal "command.clarification_required", event[:event]
    assert_includes event[:payload][:fields].pluck("field"), "account"
  end

  test "expense choices offer spending accounts first and never a loan" do
    event = command("午饭25刀")
    options = event[:payload][:fields].first["options"].map { |o| o["value"] }
    assert_equal [@chase.id.to_s, @bofa.id.to_s], options
    refute_includes options, @mortgage.id.to_s
  end

  test "naming a loan for an expense is a question, never a silent choice" do
    g = BillieCommand::Gateway.new(user: @user, urls: URLS, system_one: nil, interpreter: ->(_u, _c) {
      Struct.new(:x) {
        def interpret(*, **) = BillieCommand::SystemTwo::Interpreter::Result.new(plan: {"kind" => "plan", "steps" => [{"intent" => "transaction.create", "parameters" => {"amount" => "25", "account" => "Home mortgage"}, "missing_fields" => [], "ambiguities" => []}]},
          provider: "mock", model: "mock", prompt_version: "t", input_tokens: 0, output_tokens: 0, cost_micros: 0, cost_kind: "none", usage_event_ids: [], repaired: false, cached: false)
      }.new
    })
    g.interpret({"request_id" => SecureRandom.uuid, "schema_version" => "1.0", "input" => "lunch 25 on the mortgage"})
    field = g.events.log.last[:payload][:fields].first
    assert_equal "account_incompatible", field["code"]
    refute_includes field["options"].map { |o| o["value"] }, @mortgage.id.to_s
  end

  test "income never goes to a card or loan; a transfer may pay a loan" do
    resolver = BillieCommand::Execution::EntityResolver.new(@user, BillieCommand::ContextBuilder.new(@user).build(locale: "en"))
    assert_equal [@bofa], resolver.accounts(:income)
    assert_includes resolver.accounts(:transfer_to), @mortgage
    refute_includes resolver.accounts(:transfer_from), @mortgage
    assert_equal :incompatible, resolver.account("Home mortgage", purpose: :spending).status
  end

  # ---------- personalization ----------

  test "a confirmed alias is used; another person's alias never is" do
    BillieCommand::Preference.create!(user: @user, kind: "account_alias", key: "小蓝卡", value: @chase.id.to_s, status: "confirmed", provenance: "explicit")
    assert_equal @chase.id.to_s, step("小蓝卡 午饭25刀")["parameters"]["account"]
    other_account = @other.finance_bank_accounts.create!(manual: true, name: "Other card", account_type: "credit_card", currency: "USD")
    BillieCommand::Preference.create!(user: @other, kind: "account_alias", key: "大红卡", value: other_account.id.to_s, status: "confirmed", provenance: "explicit")
    assert_nil step("大红卡 午饭25刀")["parameters"]["account"]
  end

  test "answering the account question records a suggestion that is offered first, never used silently" do
    event = command("午饭25刀")
    BillieCommand::Gateway.new(user: @user, urls: URLS, interpreter: NO_AI).clarify(event[:execution_id], {"account" => @bofa.id.to_s})
    suggestion = BillieCommand::Preference.find_by!(user: @user, kind: "default_account", key: "expense")
    assert_equal ["suggested", @bofa.id.to_s], [suggestion.status, suggestion.value]
    again = command("晚饭30刀")
    assert_equal "command.clarification_required", again[:event], "a suggestion never fills the account by itself"
    first = again[:payload][:fields].first["options"].first
    assert_equal [@bofa.id.to_s, true], [first["value"], first["suggested"]]
    suggestion.update!(status: "confirmed")
    confirmed = command("晚饭30刀")
    assert_equal "command.confirmation_required", confirmed[:event]
    assert_equal "BofA Checking", confirmed[:payload]["cards"].first["account"]
  end

  test "a confirmed command leaves a sanitized personal sample (no text, no amount); undo withdraws it" do
    BillieCommand::Preference.create!(user: @user, kind: "default_account", key: "expense", value: @bofa.id.to_s, status: "confirmed", provenance: "explicit")
    event = command("午饭25刀")
    assert_equal "command.confirmation_required", event[:event]
    c = gateway
    c.confirm(event[:execution_id], event[:payload]["token"])
    sample = BillieCommand::Sample.find_by!(user: @user, source: "confirmed")
    assert_equal ["personal", "transaction.create", event[:execution_id]], [sample.scope, sample.intent, sample.label["execution_id"]]
    refute_includes sample.template, "25"
    refute BillieCommand::Sample.where(scope: "global", source: "confirmed").exists?, "no cross-user copy while cross-user learning is off"
    assert_nil BillieCommand::CommandRequest.last.normalized_input
    gateway.undo(c.events.log.last[:payload][:undo][:token])
    refute BillieCommand::Sample.where(user: @user, source: "confirmed").exists?
  end

  # ---------- retention never touches other data ----------

  test "command retention only touches Billie Command tables" do
    Finance::Ledger.new(@user).create(kind: "expense", amount: "10", account_id: @bofa.id, booked_on: "2020-01-01", description: "Old")
    req = BillieCommand::Protocol.parse_request({"request_id" => SecureRandom.uuid, "schema_version" => "1.0", "input" => "x"})
    BillieCommand::Observability::RequestLogger.start(@user, req)
    tables = ActiveRecord::Base.connection.tables.reject { |t| t.start_with?("billie_command_") || %w[schema_migrations ar_internal_metadata].include?(t) }
    count = -> { tables.to_h { |t| [t, ActiveRecord::Base.connection.select_value("SELECT count(*) FROM #{ActiveRecord::Base.connection.quote_table_name(t)}")] } }
    before = count.call
    travel 10.years
    result = BillieCommand::Observability::Retention.call
    assert_equal "succeeded", result[:status]
    assert_equal 1, result[:counts]["requests_deleted"]
    assert_equal before, count.call, "financial records, login history, AI usage and audit data are untouched"
    assert_equal "succeeded", BillieCommand::RetentionRun.last.status
  end

  test "a concurrent retention run is skipped, not doubled" do
    # Hold the lock from a genuinely separate database session (test threads share one connection).
    info = ActiveRecord::Base.connection.raw_connection.conninfo_hash.slice(:dbname, :host, :port, :user, :password, :sslmode).reject { |_k, v| v.to_s.empty? }
    holder = PG.connect(**info)
    holder.exec("SELECT pg_advisory_lock(#{BillieCommand::Observability::Retention::LOCK_KEY})")
    assert_equal "skipped", BillieCommand::Observability::Retention.call[:status]
  ensure
    holder&.close
  end

  test "retention takes a transaction-level lock: skipped while another transaction holds it, free after commit" do
    info = ActiveRecord::Base.connection.raw_connection.conninfo_hash.slice(:dbname, :host, :port, :user, :password, :sslmode).reject { |_k, v| v.to_s.empty? }
    holder = PG.connect(**info)
    holder.exec("BEGIN")
    holder.exec("SELECT pg_advisory_xact_lock(#{BillieCommand::Observability::Retention::LOCK_KEY})")
    assert_equal "skipped", BillieCommand::Observability::Retention.call[:status]
    holder.exec("COMMIT")
    assert_equal "succeeded", BillieCommand::Observability::Retention.call[:status]
  ensure
    holder&.close
  end

  # ---------- performance (measured, recorded) ----------

  test "local parsing is fast enough to answer before any provider could" do
    texts = ["午饭25刀", "上个月餐饮花了多少钱？", "How much did I spend last month?", "从BOFA转500美元到Chase", "打开固定资产管理", "早餐8刀，午饭15刀，打车22刀"] * 20
    parse("warm up")
    times = texts.map do |text|
      started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
      parse(text)
      (Process.clock_gettime(Process::CLOCK_MONOTONIC) - started) * 1000
    end.sort
    p95 = times[(times.size * 0.95).floor]
    puts "\n[billie_command] System 1 parse incl. context: p50=#{times[times.size / 2].round(1)}ms p95=#{p95.round(1)}ms p99=#{times[(times.size * 0.99).floor].round(1)}ms (n=#{times.size})"
    assert_operator p95, :<, 150, "Phase 6 target: 50–150 ms for common commands"
  end
end
