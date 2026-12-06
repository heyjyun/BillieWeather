require "test_helper"

# tax.* Billie Commands through the real gateway (System 2 mocked, as in gateway_test.rb): tax.ask answers without
# writing; tax.profile.update / tax.transactions.review / tax.scenario.create preview, confirm, save a Tax workspace
# revision and undo it; undo is refused once something else changed; another account is never touched.
class BillieCommandTaxCommandsTest < ActiveSupport::TestCase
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
    travel_to Time.zone.local(2026, 6, 1, 18)
    @user = create(:onboarded_user, usage_region: "US", time_zone: "Central Time (US & Canada)")
    @store = Tax::WorkspaceStore.new(@user)
  end

  teardown { travel_back }

  def gateway(plans) = BillieCommand::Gateway.new(user: @user, urls: URLS, interpreter: ->(_u, _c) { MockInterpreter.new(plans, 0) }, system_one: nil)

  def body(input, locale: "en") = {"request_id" => SecureRandom.uuid, "schema_version" => "1.0", "input" => input, "locale" => locale, "client" => "web", "context" => {"current_page" => "overview"}}

  def plan(intent, parameters = {}) = {"kind" => "plan", "steps" => [{"intent" => intent, "parameters" => parameters}]}

  def last(g) = g.events.log.last

  def profile = Tax::Profile.new(@store.load, tax_year: 2026)

  def card_of(event) = (event[:payload][:cards] || event[:payload]["cards"]).first.with_indifferent_access

  def preview(intent, parameters, input)
    g = gateway(plan(intent, parameters))
    g.interpret(body(input))
    last(g)
  end

  def confirm(event)
    c = BillieCommand::Gateway.new(user: @user, urls: URLS)
    c.confirm(event[:execution_id], event[:payload]["token"])
    last(c)
  end

  test "the tax commands are registered, available on the website and selected for tax input" do
    ids = BillieCommand::Registry.available_for(@user).map(&:id)
    assert_empty %w[tax.ask tax.profile.update tax.transactions.review tax.scenario.create] - ids
    selected, = BillieCommand::SystemTwo::ToolSelector.select("今年我要交多少税？", BillieCommand::Registry.available_for(@user))
    assert_includes selected.map(&:id), "tax.ask"
    assert BillieCommand::Registry.fetch("tax.ask").read?
    assert BillieCommand::Registry.fetch("tax.profile.update").mutation?
  end

  test "a surface whose URL allowlist has no Tax page still runs the commands (the card just has no link)" do
    strict = ->(name, **_params) {
      raise ArgumentError, "unknown destination" unless name.to_s == "finance_dashboard"
      "/app"
    }
    g = BillieCommand::Gateway.new(user: @user, urls: strict, interpreter: ->(_u, _c) { MockInterpreter.new(plan("tax.ask", {"question" => "What tax information is missing?"}), 0) }, system_one: nil)
    g.interpret(body("What tax information is missing?"))
    assert_equal "command.completed", last(g)[:event], last(g).inspect
    assert_nil card_of(last(g))[:url]
  end

  test "tax.ask answers from the estimate and never writes" do
    event = preview("tax.ask", {"question" => "What information is missing?"}, "What information is missing?")
    assert_equal "command.completed", event[:event], event.inspect
    card = card_of(event)
    assert_equal "list", card[:type]
    assert_includes card[:items].map { |item| item[:label] }, I18n.t("billie.tax.facts.residency_country.label")
    assert_equal I18n.t("billie.tax.common.disclaimer"), card[:disclaimer]
    assert_equal 0, @store.load.revision
  end

  test "tax.profile.update previews facts, applies them on confirmation as the person's, and undoes" do
    event = preview("tax.profile.update", {"statement" => "I live in the US and I started freelancing"}, "I started freelancing")
    assert_equal "command.confirmation_required", event[:event], event.inspect
    labels = card_of(event)[:changes].map { |row| row[:label] }
    assert_includes labels, I18n.t("billie.tax.facts.income_self_employment.label")
    assert_nil profile.value("income.self_employment"), "nothing before confirmation"
    done = confirm(event)
    assert_equal "command.completed", done[:event], done.inspect
    assert profile.true?("income.self_employment")
    assert_equal "user_confirmation", profile.fact("income.self_employment").dig("provenance", "source")
    BillieCommand::Gateway.new(user: @user, urls: URLS).undo(done[:payload][:undo][:token])
    assert_nil profile.value("income.self_employment"), "undo restores the workspace as it was"
    assert @store.verify.ok
  end

  test "undo is refused when the Tax workspace changed after the command" do
    @store.update(action: "seed") { |ws| Tax::Profile.new(ws, tax_year: 2026).set!("residency.country", "US", source: "user_input", year_scope: :all) }
    done = confirm(preview("tax.profile.update", {"statement" => "I rent out an apartment"}, "I rent out an apartment"))
    @store.update(action: "other") { |ws| Tax::Profile.new(ws, tax_year: 2026).set!("household.dependents", 2, source: "user_input") }
    u = BillieCommand::Gateway.new(user: @user, urls: URLS)
    u.undo(done[:payload][:undo][:token])
    assert_equal "command.failed", last(u)[:event], last(u).inspect
    assert profile.true?("income.rental")
    assert_equal 2, profile.value("household.dependents")
  end

  test "tax.profile.update with no tax facts asks instead of guessing" do
    event = preview("tax.profile.update", {"statement" => "hello there"}, "hello there")
    refute_equal "command.confirmation_required", event[:event]
    assert_equal 0, @store.load.revision
  end

  test "tax.transactions.review confirms suggested treatments for the person's own transactions only, undoably" do
    statement = Finance::Statement.create!(user: @user, filename: "t.csv", currency: "USD", sha256: "f" * 64, transaction_count: 1)
    mine = Finance::Transaction.create!(user: @user, statement: statement, booked_on: Date.new(2026, 3, 1), description: "Client invoice", amount: 900, category: "Side income", kind: "income")
    other = create(:onboarded_user)
    other_statement = Finance::Statement.create!(user: other, filename: "o.csv", currency: "USD", sha256: "9" * 64, transaction_count: 1)
    Finance::Transaction.create!(user: other, statement: other_statement, booked_on: Date.new(2026, 3, 1), description: "Theirs", amount: 900, category: "Side income", kind: "income")
    event = preview("tax.transactions.review", {}, "Review my transactions for tax")
    assert_equal "command.confirmation_required", event[:event], event.inspect
    done = confirm(event)
    assert_equal "command.completed", done[:event]
    mappings = @store.load.mappings
    assert_equal ["self_employment_income", "confirmed"], mappings[mine.id.to_s].values_at("tax_class", "review_status")
    assert_equal 1, mappings.size, "another account's transactions are never mapped"
    assert_empty Tax::WorkspaceStore.new(other).load.mappings
    BillieCommand::Gateway.new(user: @user, urls: URLS).undo(done[:payload][:undo][:token])
    assert_empty @store.load.mappings
  end

  test "tax.scenario.create shows the deterministic tax effect and saves the scenario on confirmation" do
    @store.update(action: "seed") do |ws|
      p = Tax::Profile.new(ws, tax_year: 2026)
      p.set!("residency.country", "US", source: "user_input", year_scope: :all)
      p.set!("filing.status", "single", source: "user_input")
      p.set!("income.employment", false, source: "user_input")
      p.set!("income.self_employment", true, source: "user_input")
      p.set!("income.self_employment.annual_net", "50000", source: "user_input")
      nil
    end
    event = preview("tax.scenario.create", {"scenario_type" => "business_expense", "amount" => "3000"}, "What if I buy a $3,000 laptop?")
    assert_equal "command.confirmation_required", event[:event], event.inspect
    rows = card_of(event)[:changes]
    assert_equal I18n.t("billie.tax.assistant.lines.total_tax"), rows.first[:label]
    assert_empty @store.load.scenarios
    confirm(event)
    assert_equal ["business_expense", "3000.00"], @store.load.scenarios.last.values_at("type", "amount")
  end
end
