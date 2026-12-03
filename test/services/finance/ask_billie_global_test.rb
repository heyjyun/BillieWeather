require "test_helper"
require "support/billie_method_stub"
require "support/managed_ai_helpers"

# Receivables tool, page context and labels of the global Ask Billie assistant. Provider responses
# and the receivables analysis are MOCKED.
class Finance::AskBillieGlobalTest < ActiveSupport::TestCase
  include BillieMethodStub
  include ManagedAiHelpers

  ANALYSIS = {
    status: "ok", as_of: "2026-11-30", currency: "USD", missing_valuations: 0,
    totals: {total_receivables: "300.00", estimated_loss: "40.00", estimated_loss_label: "uncalibrated_estimate"},
    aging: [{bucket: "current", count: 1, amount: "100.00"}], risk_levels: {"high" => 1, "low" => 1},
    invoices: [
      {id: 1, number: "INV-1", customer_id: 7, customer_name: "Calm Co", classification: "current", risk_level: "low", days_overdue: 0,
       probability_collect_90: 0.9, probability_label: "uncalibrated_estimate", calibrated: false, features: {secret_feature: 1}, hold_reason: "free text"},
      {id: 2, number: "INV-2", customer_id: 8, customer_name: "Card 4111 1111 1111 1111", classification: "overdue", risk_level: "high", days_overdue: 40,
       probability_collect_90: 0.3, probability_label: "uncalibrated_estimate", calibrated: false, explanation_factors: [{factor: "days_overdue"}]},
      {id: 3, number: "INV-3", customer_id: 7, customer_name: "Calm Co", classification: "paid", risk_level: "none", days_overdue: 0}
    ],
    customers: [{id: 7, name: "Calm Co", outstanding: "100.00", risk_level: "low", confidence: "low", history: {settled: 2}}],
    risk_adjusted_forecast: {horizon_days: 90, label: "uncalibrated_estimate", points: (0..90).map { |day| {date: day.to_s, expected_cumulative: day.to_s} }},
    model: {name: "baseline-heuristic-v1", calibrated: false, note: "Uncalibrated estimate"}
  }.freeze

  setup do
    @user = create(:onboarded_user, :with_managed_ai_consent, usage_region: "US")
  end

  def with_analysis(data = ANALYSIS, &block)
    analysis = Object.new
    analysis.define_singleton_method(:to_h) { data }
    stub_method(Finance::Receivables, :enabled?, true) do
      stub_method(Finance::Receivables::Analysis, :new, ->(**) { analysis }, &block)
    end
  end

  test "the receivables tool is listed only while Receivables Risk Analysis is on" do
    stub_method(Finance::Receivables, :enabled?, false) do
      refute_includes Ai::FinancialReads.definitions.pluck(:name), "billie_receivables_risk"
      assert_equal({error: "unavailable"}, Ai::FinancialReads.new(@user).call("billie_receivables_risk", {}))
    end
    stub_method(Finance::Receivables, :enabled?, true) do
      assert_includes Ai::FinancialReads.definitions.pluck(:name), "billie_receivables_risk"
    end
  end

  test "the receivables tool passes uncalibrated labels through and minimizes the data" do
    reads = Ai::FinancialReads.new(@user)
    data = with_analysis { reads.call("billie_receivables_risk", {}) }.fetch(:data)
    assert_equal "uncalibrated_estimate", data[:probability_label]
    assert_includes data[:instructions], "uncalibrated"
    assert_equal [2, 1], data[:invoices].pluck(:id), "open invoices only, riskiest first"
    assert_equal "[redacted]", data[:invoices].first[:customer_name]
    refute data[:invoices].any? { |row| row.key?(:features) || row.key?(:hold_reason) }
    assert_equal [false, false], data[:invoices].pluck(:calibrated)
    assert_equal [30, 60, 90].map(&:to_s), data.dig(:risk_adjusted_forecast, :points).pluck(:date)
    refute data[:customers].first.key?(:history)
    assert_includes reads.notices, "receivables_uncalibrated"
  end

  test "filtered receivable reads cannot attribute portfolio aggregates to an invoice or customer" do
    reads = Ai::FinancialReads.new(@user)
    lookup = ->(args) { with_analysis { reads.call("billie_receivables_risk", args) }.fetch(:data) }
    [:totals, :aging, :risk_levels, :missing_valuations, :risk_adjusted_forecast].each { |field| assert lookup.call({}).key?(field) }
    paid = lookup.call({"invoice_id" => 3})
    assert_equal ["invoice", true, [], []], paid.values_at(:scope, :matched, :customers, :invoices)
    assert_equal "paid", paid.dig(:matched_invoice, :classification)
    missing = lookup.call({"invoice_id" => 1, "customer_id" => 8})
    assert_equal [false, nil, [], []], missing.values_at(:matched, :matched_invoice, :customers, :invoices)
    customer = lookup.call({"customer_id" => 7})
    assert_equal ["customer", [7], [1]], [customer[:scope], customer[:customers].pluck(:id), customer[:invoices].pluck(:id)]
    [paid, missing, customer].each do |report|
      assert_empty report.keys & %i[totals aging risk_levels missing_valuations risk_adjusted_forecast]
    end
  end

  test "insufficient data is labelled and a single invoice can be selected" do
    reads = Ai::FinancialReads.new(@user)
    data = with_analysis(ANALYSIS.merge(status: "insufficient_data")) { reads.call("billie_receivables_risk", {"invoice_id" => 1}) }.fetch(:data)
    assert_equal "insufficient_data", data[:status]
    assert_equal [1], data[:invoices].pluck(:id)
    assert_includes reads.notices, "receivables_insufficient_data"
    assert_equal({error: "invalid_arguments"}, reads.call("billie_receivables_risk", {"invoice_id" => "1; drop"}))
  end

  test "receivables pages suggest the receivables questions" do
    keys = with_analysis { Finance::AskBilliePageContext.new(user: @user, page: "receivables").suggestion_keys }
    assert_equal %w[riskiest_invoices bad_debt_exposure collect_90_days will_customer_pay], keys
    stub_method(Finance::Receivables, :enabled?, false) do
      assert_empty Finance::AskBilliePageContext.new(user: @user, page: "receivables").suggestion_keys & Finance::AskBilliePageContext::RECEIVABLE_SUGGESTIONS
    end
  end

  test "a financial-data answer that used receivables carries the uncalibrated notice and instructions" do
    adapter = Ai::Adapters::OpenaiChat.new(provider: "gemini", base_url: "https://generativelanguage.googleapis.com/v1beta/openai",
      api_key: "synthetic", model: ManagedAiHelpers::MODELS["S3"], retries: 0)
    replies = [{role: "assistant", content: "", tool_calls: [{id: "r1", type: "function", function: {name: "billie_receivables_risk", arguments: "{}"}}]},
      {role: "assistant", content: "INV-2 is the riskiest (uncalibrated estimate: 30% within 90 days)."}]
    bodies = []
    adapter.define_singleton_method(:perform) do |request, _uri, timeout:|
      bodies << JSON.parse(request.body)
      response = Net::HTTPOK.new("1.1", "200", "OK")
      body = JSON.generate(choices: [{message: replies.shift, finish_reason: "stop"}], usage: {prompt_tokens: 10, completion_tokens: 2})
      response.define_singleton_method(:body) { body }
      response
    end
    answer = with_analysis do
      with_managed do
        stub_method(Ai::LayerConfig, :adapter, adapter) do
          Finance::AskBilliePermission.update!(@user, "allowed")
          Finance::AskBillieGlobal.new(@user).ask(question: "Which outstanding invoices are most risky?", page: "receivables")
        end
      end
    end
    assert_includes answer.notices, "receivables_uncalibrated"
    assert answer.financial_context
    system = bodies.first["messages"].first["content"]
    assert_includes system, "never present them as"
    refute_includes JSON.generate(bodies), "4111 1111"
    assert_equal 2, @user.finance_assistant_messages.count
  end

  test "an unknown jurisdiction is named as unknown rather than assumed" do
    Finance::Profile.find_or_create_by!(user: @user).update_columns(tax_country: nil)
    @user.update_columns(usage_region: UsageRegion::OTHER_CODE)
    assistant = Finance::AskBillieGlobal.new(@user)
    assert_nil assistant.jurisdiction[:country]
    assert_includes assistant.tax_disclaimer, "not set"
  end
end
