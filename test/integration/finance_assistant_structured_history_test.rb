require "test_helper"
require "support/managed_ai_helpers"

# Structured history restoration (BAIE phases 07/12/19, deliverables 10–13): every billie-response/1 block type
# is stored with its block schema version, restored on reopen, re-validated against the current schema and the
# current authorization, and never restored as an executable action. The assistant result is a synthetic stub
# (no provider call); results are mocked.
class FinanceAssistantStructuredHistoryTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include BillieMethodStub
  include ManagedAiHelpers

  FINANCIAL = %w[monthly_comparison forecast sources proposal clarification].freeze
  ALL = (FINANCIAL + %w[notices disclaimer]).freeze

  setup do
    @owner, @other = %w[owner other].map do |label|
      create(:onboarded_user, :with_managed_ai_consent, email: "#{label}-#{SecureRandom.uuid}@example.com", usage_region: "US")
    end
    Finance::AskBilliePermission.update!(@owner, "allowed")
    @execution = execution_for(@owner)
    @calls = 0
  end

  test "every block type is stored, restored on reopen and renders the same payload as the live answer" do
    sign_in @owner
    request_id = SecureRandom.uuid
    with_stub do
      post finance_assistant_messages_path(locale: "en"), params: {question: "What tax could I owe on my forecast?", page: "dashboard", request_id: request_id}, as: :json
    end
    assert_response :success
    live = response.parsed_body
    assert_equal ALL.sort, live.dig("response", "blocks").pluck("type").without("markdown").sort
    stored = @owner.finance_assistant_messages.find_by!(role: "assistant")
    assert_equal 2, stored.response_artifact.fetch("schema")
    assert stored.response_artifact.fetch("blocks").all? { |block| block["v"] == Finance::BillieResponse::BLOCKS.fetch(block["type"]) }
    refute_includes JSON.generate(stored.response_artifact), "secret-confirmation-token", "a confirmation token is never stored"

    historic = with_managed { history }.find { |row| row["id"] == stored.id }
    assert_equal live.fetch("answer"), historic.fetch("content"), "the restored final answer equals the live final answer"
    assert_equal live.fetch("response"), historic.fetch("response"), "the restored blocks equal the live blocks"
    assert_equal false, historic.dig("response", "degraded")
    proposal = block(historic, "proposal")
    assert_equal "awaiting_confirmation", proposal.fetch("status")
    refute_match(/token|execution_id|confirm_url/, JSON.generate(historic.fetch("response")))
    assert_equal ["Checking", "Savings"], block(historic, "clarification").fetch("options")
    assert_equal [{"url" => "/app/transactions?category=Food", "label" => "Food in October"}], block(historic, "sources").fetch("items")
    assert_equal "-12.50", block(historic, "forecast").dig("first_shortfall", "balance")
    assert_equal ["2026-10-01", "17.01", "4.09"], block(historic, "monthly_comparison").fetch("monthly").sole.values_at("month", "income", "expenses")
    assert_includes block(historic, "disclaimer").fetch("text"), "US"

    # The proposal's final status is the owner's execution status, read again on every reopen.
    {"completed" => "confirmed", "cancelled" => "cancelled", "expired" => "expired"}.each do |status, shown|
      @execution.update!(status: status)
      assert_equal shown, block(with_managed { history }.find { |row| row["id"] == stored.id }, "proposal").fetch("status")
    end
    @execution.update!(status: "awaiting_confirmation", expires_at: 1.minute.ago)
    assert_equal "expired", block(with_managed { history }.find { |row| row["id"] == stored.id }, "proposal").fetch("status")
  end

  test "a retried request returns the stored turn without asking again or storing a duplicate" do
    sign_in @owner
    request_id = SecureRandom.uuid
    first = nil
    with_stub do
      post finance_assistant_messages_path(locale: "en"), params: {question: "Compare my months", page: "dashboard", request_id: request_id}, as: :json
      first = response.parsed_body
      post finance_assistant_stream_path(locale: "en"), params: {question: "Compare my months", page: "dashboard", request_id: request_id}, as: :json
    end
    assert_response :success
    done = JSON.parse(response.body.split("event: done\n").last.lines.first.delete_prefix("data: "))
    assert_equal 1, @calls, "the retry did not run the assistant (or its tools) again"
    assert_equal 2, @owner.finance_assistant_messages.count
    assert_equal first.fetch("answer"), done.fetch("answer")
    assert_equal first.fetch("response"), done.fetch("response")
    assert_empty done.fetch("proposals"), "a replay never reissues a confirmation"

    with_stub do
      post finance_assistant_messages_path(locale: "en"), params: {question: "Something else", page: "dashboard", request_id: request_id}, as: :json
    end
    assert_equal 2, @calls, "a reused id with another question is a new request"
    assert_equal 4, @owner.finance_assistant_messages.count
  end

  test "the streamed final answer equals the restored answer" do
    sign_in @owner
    with_stub do
      post finance_assistant_stream_path(locale: "en"), params: {question: "Compare my months", page: "dashboard", request_id: SecureRandom.uuid}, as: :json
    end
    assert_response :success
    deltas = response.body.split("\n\n").filter_map { |chunk| chunk.include?("event: delta") ? JSON.parse(chunk.lines.find { |l| l.start_with?("data:") }.delete_prefix("data: "))["text"] : nil }
    done = JSON.parse(response.body.split("event: done\n").last.lines.first.delete_prefix("data: "))
    historic = with_managed { history }.find { |row| row["role"] == "assistant" }
    assert_equal deltas.join, historic.fetch("content")
    assert_equal done.fetch("answer"), historic.fetch("content")
    assert_equal done.fetch("response"), historic.fetch("response")
  end

  test "revoking the financial-data permission between store and reopen withholds every financial block" do
    sign_in @owner
    with_stub { post finance_assistant_messages_path(locale: "en"), params: {question: "Any tax due on my forecast?", page: "dashboard"}, as: :json }
    assert_response :success
    patch finance_assistant_permission_path(locale: "en"), params: {state: "denied"}, as: :json
    assert_response :success
    row = with_managed { history }.find { |r| r["role"] == "assistant" }
    types = row.dig("response", "blocks").pluck("type")
    assert_equal %w[markdown notices disclaimer], types
    assert_nil row["monthly_summary"]
    refute_match(/17\.01|Food in October|Checking/, JSON.generate(row))
  end

  test "a foreign user's turns and executions are never restored" do
    foreign = @other.finance_assistant_messages.create!(role: "assistant", content: "Other answer", financial_context: true,
      response_artifact: artifact(blocks: [proposal_block(execution_for(@other).id)]))
    mine = @owner.finance_assistant_messages.create!(role: "assistant", content: "Mine", financial_context: true,
      response_artifact: artifact(blocks: [proposal_block(execution_for(@other).id), proposal_block(@execution.id)]))
    sign_in @owner
    rows = with_managed { history }
    assert_empty rows.select { |row| row["id"] == foreign.id }
    restored = rows.find { |row| row["id"] == mine.id }
    assert_equal 1, restored.dig("response", "blocks").count { |b| b["type"] == "proposal" }, "only the owner's own execution is shown"
  end

  test "legacy, corrupt and unknown payloads degrade to the safe narrative" do
    legacy = @owner.finance_assistant_messages.create!(role: "assistant", content: "Legacy", financial_context: true,
      response_artifact: {"version" => "billie-response/1", "monthly_summary" => {"currency" => "USD", "monthly" => [{"month" => "2026-09-01", "income" => "1.00", "expenses" => "2.00"}]}})
    corrupt = {
      "unknown_version" => {"version" => "billie-response/9", "schema" => 2, "blocks" => []},
      "unknown_schema" => artifact(blocks: []).merge("schema" => 7),
      "blocks_not_array" => artifact(blocks: "<script>alert(1)</script>"),
      "unknown_type" => artifact(blocks: [{"type" => "html", "v" => 1, "data" => {"html" => "<img src=x onerror=alert(1)>"}}]),
      "wrong_version" => artifact(blocks: [{"type" => "notices", "v" => 2, "data" => {"keys" => ["receivables_calibrated"]}}]),
      "javascript_url" => artifact(blocks: [{"type" => "sources", "v" => 1, "data" => {"items" => [{"url" => "javascript:alert(1)", "label" => "x"}]}}]),
      "protocol_relative" => artifact(blocks: [{"type" => "sources", "v" => 1, "data" => {"items" => [{"url" => "//evil.example/x", "label" => "x"}]}}]),
      "extra_field" => artifact(blocks: [{"type" => "disclaimer", "v" => 1, "data" => {"kind" => "tax", "jurisdiction" => nil, "onclick" => "x"}}]),
      "unknown_notice" => artifact(blocks: [{"type" => "notices", "v" => 1, "data" => {"keys" => ["<b>bold</b>"]}}]),
      "executable_proposal" => artifact(blocks: [{"type" => "proposal", "v" => 1, "data" => proposal_block(@execution.id)["data"].merge("token" => "t", "confirm_url" => "/x")}]),
      "not_a_hash" => "garbage"
    }.to_h { |name, stored| [name, @owner.finance_assistant_messages.create!(role: "assistant", content: "Narrative #{name}", financial_context: true, response_artifact: stored)] }
    sign_in @owner
    rows = with_managed { history }.index_by { |row| row["id"] }
    restored = rows.fetch(legacy.id)
    assert_equal %w[markdown monthly_comparison], restored.dig("response", "blocks").pluck("type")
    assert_equal "USD", restored.fetch("monthly_summary").fetch("currency")
    corrupt.each do |name, message|
      row = rows.fetch(message.id)
      assert_equal "Narrative #{name}", row.fetch("content")
      assert_equal %w[markdown], row.dig("response", "blocks").pluck("type"), name
      assert_equal true, row.dig("response", "degraded"), name
      refute row.key?("response_artifact")
    end
  end

  private

  def with_stub(&block)
    result = {answer: "October comparison and forecast", provider: "Synthetic (mocked)",
              monthly_summary: {currency: "USD", monthly: [{month: "2026-10-01", income: "17.01", expenses: "4.09", net: "12.92"}]},
              forecast: {currency: "USD", days: 30, current_balance: BigDecimal(100), projected_balance: BigDecimal("-12.5"), balance_available: true,
                         balance_complete: true, missing_valuations: 0, first_shortfall: {date: Date.new(2026, 12, 20), balance: BigDecimal("-12.5")}},
              sources: [{url: "/app/transactions?category=Food", summary: {message: "{category} in October", vars: {category: "Food"}}}],
              notices: ["receivables_uncalibrated"],
              proposals: [{kind: "billie_command", action: "transactions.categorize", execution_id: @execution.id, token: "secret-confirmation-token",
                           expires_at: 10.minutes.from_now, preview: {}, summary: "categorize · Coffee"}],
              clarifications: [{question: "Which account?", fields: [{"field" => "account", "options" => [{"label" => "Checking"}, "Savings"]}]}]}
    calls = method(:count_call)
    stub = Object.new
    stub.define_singleton_method(:call) { |**, &on_delta|
      calls.call
      on_delta&.call(result[:answer])
      result
    }
    with_managed { stub_method(Finance::AskBillie, :new, ->(_user) { stub }, &block) }
  end

  def count_call = (@calls += 1)

  def history
    get finance_assistant_path(locale: "en"), as: :json
    assert_response :success
    response.parsed_body.fetch("messages")
  end

  def block(row, type) = row.dig("response", "blocks").find { |b| b["type"] == type }&.fetch("data")

  def artifact(blocks:) = {"version" => "billie-response/1", "schema" => 2, "blocks" => blocks}

  def proposal_block(execution_id)
    {"type" => "proposal", "v" => 1, "data" => {"execution_id" => execution_id, "action" => "transactions.categorize", "summary" => "categorize", "expires_at" => nil}}
  end

  def execution_for(user)
    request = BillieCommand::CommandRequest.create!(user: user, request_id: SecureRandom.uuid, schema_version: "1", client: "web", status: "confirmation")
    BillieCommand::CommandExecution.create!(user: user, command_request: request, status: "awaiting_confirmation", risk: "low",
      plan_digest: "a" * 64, idempotency_key: SecureRandom.hex(8), expires_at: 10.minutes.from_now)
  end
end
