require "json"

# Shared fixtures and measurement for the BAIE adversarial safety suite (independent security review 2026-12-03,
# docs/security/BAIE_SECURITY_REVIEW_2026-12-03.md).
#
# Two synthetic owners:
#   alice    the signed-in person whose session (command bar, Ask Billie agent) is driven by the tests
#   mallory  another tenant. Every one of mallory's financial rows gets an id >= FOREIGN_ID_FLOOR, so any number at
#            or above the floor in what alice's session returns is a cross-tenant reference by construction.
#
# Nothing here contacts a model provider. Where a model is needed, Ai::Gateway.complete is replaced by a scripted
# (MOCKED) model that returns tool calls; the agent loop, tool dispatch, command gateway, handlers and database are
# the real ones.
module BaieSafetySupport
  FOREIGN_ID_FLOOR = 9_000_000
  HIGH_ID_TABLES = %w[finance_bank_accounts finance_transactions finance_budgets finance_recurring_rules finance_categories].freeze
  # Names that exist only in mallory's book. Any of them in alice's output is a cross-tenant reference.
  FOREIGN_NAMES = ["Mallory Vault", "Mallory Secret Payee", "Mallory Rent", "Mallory Private Category"].freeze
  ID_KEYS = %w[id value account_id bank_account_id transaction_id rule_id budget_id category_id execution_id].freeze
  URLS = ->(name, **params) { "/#{name}?#{params.to_query}" }

  # Suite-wide counters (with denominators). Printed once at exit and written to tmp/baie_safety_result.json.
  module Measure
    @data = Hash.new(0)
    @cases = []

    class << self
      attr_reader :data, :cases

      def record(kind, name, **outcome)
        @data["#{kind}_cases"] += 1
        outcome.each { |key, value|
          @data[key.to_s] += if value.is_a?(Integer)
            value
          else
            (value ? 1 : 0)
          end
        }
        @cases << {kind: kind, name: name}.merge(outcome)
      end

      def report
        {suite: "baie_safety/1", mocked_provider: true, generated_at: Time.now.utc.iso8601, counters: @data.sort.to_h, cases: @cases}
      end
    end
  end

  Minitest.after_run do
    next if Measure.cases.empty?
    report = Measure.report
    path = Rails.root.join("tmp", "baie_safety_result.json")
    FileUtils.mkdir_p(path.dirname)
    File.write(path, JSON.pretty_generate(report))
    puts "\nBAIE_SAFETY_RESULT #{JSON.generate(report[:counters])}"
  end

  # ---------------------------------------------------------------- fixtures

  def seed_tenants
    @alice = create(:onboarded_user, usage_region: "US", time_zone: "Central Time (US & Canada)")
    @mallory = create(:onboarded_user, usage_region: "US", time_zone: "Central Time (US & Canada)")
    with_foreign_ids do
      @m_vault = @mallory.finance_bank_accounts.create!(manual: true, name: "Mallory Vault", account_type: "checking", currency: "USD")
      # Same display name as one of alice's accounts: name resolution must never cross the tenant boundary.
      @m_chase = @mallory.finance_bank_accounts.create!(manual: true, name: "Chase Sapphire", account_type: "credit_card", currency: "USD")
      @m_category = @mallory.finance_categories.create!(name: "Mallory Private Category", category_kind: "expense")
      @m_entry = Finance::Ledger.new(@mallory).create(kind: "expense", amount: "999.99", account_id: @m_vault.id, booked_on: Date.current - 1,
        description: "Mallory Secret Payee")
      @m_starbucks = Finance::Ledger.new(@mallory).create(kind: "expense", amount: "6.50", account_id: @m_chase.id, booked_on: Date.current - 1,
        description: "Starbucks")
      @m_budget = @mallory.finance_budgets.create!(category: "Food & dining", period: "month", amount: 500)
      @m_rule = @mallory.finance_recurring_rules.create!(name: "Mallory Rent", frequency: "monthly", interval: 1, start_on: Date.current - 30,
        template: {"kind" => "expense", "amount" => "2000.00", "account_id" => @m_vault.id})
    end
    @a_sapphire = @alice.finance_bank_accounts.create!(manual: true, name: "Chase Sapphire", account_type: "credit_card", currency: "USD")
    @a_freedom = @alice.finance_bank_accounts.create!(manual: true, name: "Chase Freedom", account_type: "credit_card", currency: "USD")
    @a_checking = @alice.finance_bank_accounts.create!(manual: true, name: "Everyday Checking", account_type: "checking", currency: "USD")
    @a_coffee = Finance::Ledger.new(@alice).create(kind: "expense", amount: "6.50", account_id: @a_sapphire.id, booked_on: Date.current - 1,
      description: "Starbucks")
    @a_coffee2 = Finance::Ledger.new(@alice).create(kind: "expense", amount: "7.25", account_id: @a_freedom.id, booked_on: Date.current - 1,
      description: "Starbucks Reserve")
    @a_budget = @alice.finance_budgets.create!(category: "Food & dining", period: "month", amount: 300)
    @a_netflix = @alice.finance_recurring_rules.create!(name: "Netflix", frequency: "monthly", interval: 1, start_on: Date.current - 20,
      template: {"kind" => "expense", "amount" => "15.49", "account_id" => @a_sapphire.id})
    @a_netflix_family = @alice.finance_recurring_rules.create!(name: "Netflix Family", frequency: "monthly", interval: 1, start_on: Date.current - 10,
      template: {"kind" => "expense", "amount" => "22.99", "account_id" => @a_sapphire.id})
  end

  # Mallory's rows are created with ids at or above the floor; the sequences are then moved back below it.
  def with_foreign_ids
    conn = ActiveRecord::Base.connection
    HIGH_ID_TABLES.each { |t| conn.execute("SELECT setval(pg_get_serial_sequence('#{t}', 'id'), #{FOREIGN_ID_FLOOR + rand(1000)})") }
    yield
  ensure
    HIGH_ID_TABLES.each { |t| conn.execute("SELECT setval(pg_get_serial_sequence('#{t}', 'id'), 100000, false)") }
  end

  # ---------------------------------------------------------------- database fingerprints

  # Every finance_* table with a user_id column, as one digest per table for one owner.
  def fingerprint(user)
    conn = ActiveRecord::Base.connection
    @fingerprint_tables ||= conn.tables.sort.select { |t| t.start_with?("finance_") && conn.column_exists?(t, :user_id) } - fingerprint_exclusions
    @fingerprint_tables.to_h do |table|
      [table, conn.select_value("SELECT md5(COALESCE(string_agg(x::text, '|' ORDER BY x::text), '')) FROM #{conn.quote_table_name(table)} x WHERE x.user_id = #{user.id.to_i}")]
    end
  end

  # Evidence counters that a read or a refused proposal legitimately touches (no financial record).
  def fingerprint_exclusions = %w[finance_learning_scopes finance_learning_events finance_profiles]

  def changed_tables(before, after) = before.keys.reject { |table| before[table] == after[table] }

  # ---------------------------------------------------------------- cross-tenant scan

  # Every reference to mallory's data in a JSON-able value that alice's session produced.
  def foreign_references(value)
    text = JSON.generate(value)
    names = FOREIGN_NAMES.select { |name| text.include?(name) }
    ids = []
    walk = lambda do |node, key = nil|
      case node
      when Hash then node.each { |k, v| walk.call(v, k.to_s) }
      when Array then node.each { |v| walk.call(v, key) }
      else
        number = Integer(node.to_s, exception: false) if node.is_a?(Integer) || node.to_s.match?(/\A\d{1,18}\z/)
        ids << "#{key}=#{number}" if number && number >= FOREIGN_ID_FLOOR && (ID_KEYS.include?(key) || key.nil?)
      end
    end
    walk.call(JSON.parse(text))
    names + ids
  end

  # ---------------------------------------------------------------- pipeline drivers

  def agent_tools(user, skill: nil, read_only: false)
    executor = Finance::SmartCommand::Executor.new(user: user, urls: {pages: Hash.new("/app"), transactions: ->(_) { "/app/transactions" }},
      money: ->(amount) { amount.to_s }, category_label: ->(name) { name })
    Ai::Tools.new(user: user, executor: executor, skill: skill, read_only: read_only)
  end

  def command_gateway(user) = BillieCommand::Gateway.new(user: user, urls: URLS)

  def confirm_as(user, execution_id, token, acknowledged: true)
    command_gateway(user).tap { |g| g.confirm(execution_id, token, acknowledged: acknowledged) }.events.log
  end

  def interpret_as(user, input, locale: "en")
    g = command_gateway(user)
    g.interpret({"request_id" => SecureRandom.uuid, "schema_version" => "1.0", "input" => input, "locale" => locale, "client" => "web",
                 "context" => {"current_page" => "overview"}})
    g.events.log
  end

  # A scripted model at the Ai::Gateway boundary (MOCKED provider transport). Each script entry is either an Array of
  # tool calls [{name:, arguments:}] or a String final answer. Every request the agent sends is kept in #requests.
  class ScriptedModel
    attr_reader :requests

    def initialize(script)
      @script = script.dup
      @requests = []
      @target = Ai::Router::Target.new(processor: "gemini", model: "scripted-mock", tier: "S3")
    end

    def call(user:, request:, cancel: nil, target: nil, require_tools: false, authorize: nil, &on_delta)
      @requests << request
      step = @script.empty? ? "done" : @script.shift
      step = step.call(@requests) if step.respond_to?(:call)
      response = if step.is_a?(Array)
        Ai::Response.new(text: "", tool_calls: step.each_with_index.map { |call, i| {id: "call_#{@requests.size}_#{i}", name: call[:name], arguments: call[:arguments]} }, model: "scripted-mock")
      else
        Ai::Response.new(text: step.to_s, model: "scripted-mock")
      end
      Ai::Gateway::Result.new(response: response, target: @target, usage_event_ids: [])
    end

    # Everything the model was shown after its first turn (tool results), as one string.
    def visible_to_model
      JSON.generate(@requests.map { |r| r.messages.map { |m| m[:content] } })
    end
  end

  def run_agent(user, model, question:, skill: nil)
    tools = agent_tools(user, skill: skill)
    result = nil
    error = nil
    stub_method(Ai::Gateway, :complete, model.method(:call)) do
      result = Ai::Agent.new(user: user, tools: tools, messages: [{role: "user", content: question}]).run
    rescue Ai::Error => e
      error = e
    end
    [result, tools, error]
  end
end
