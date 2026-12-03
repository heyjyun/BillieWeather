require "test_helper"
require "support/billie_method_stub"

class Ai::LayerMetricsTest < ActiveSupport::TestCase
  include BillieMethodStub

  setup { @user = create(:onboarded_user) }

  def usage(tier, simulated, user: @user, **data)
    user.ai_usage_events.create!({route: "managed", task: (tier == "S1") ? "categorize" : "insights",
                                  provider: Ai::LayerConfig.provider(tier), model: "synthetic", intelligence_layer: tier,
                                  credential_reference: Ai::LayerConfig.reference(tier), runtime_environment: Ai::LayerConfig.environment,
                                  simulated: simulated, status: "ok", provider_attempts: 1, duration_ms: 5, created_at: Time.current}.merge(data))
  end

  test "an operator-configured per-decision price reserves and settles explicit provider charges separately" do
    target = Ai::Router::Target.new(processor: "gemini_decisions", tier: "S1", model: "gemini-decision-fixture")
    request = Ai::Request.new(task: Ai::Tasks::CATEGORIZE, messages: [])
    Ai::ModelPrice.create!(provider: "gemini_decisions", model: target.model, billing_unit: "decisions", micros_per_unit: 7)
    estimates = Object.new
    estimates.define_singleton_method(:estimated_tokens) { |_, stream:| [10, 0] }
    estimates.define_singleton_method(:estimated_billing_units) { |_| ["decisions", 3] }
    estimates.define_singleton_method(:maximum_attempts) { |stream:| 1 }
    reservation = stub_method(Ai::Router, :execution_targets, [target]) do
      stub_method(Ai::Policy, :check!, ->(*, proposed:, **_) { assert_equal 21, proposed[:cost_micros] }) do
        Ai::UsageMeter.reserve!(user: @user, target: target, request: request, adapter: estimates, stream: false)
      end
    end
    assert_equal [21, 3, nil, "S1", "BAIE_S1_GEMINI_API_KEY"], reservation.values_at(:estimated_cost_micros,
      :estimated_billing_quantity, :actual_cost_micros, :intelligence_layer, :credential_reference)
    response = Ai::Response.new(input_tokens: 9, output_tokens: 0, model: target.model, decision_confidence: 0.98,
      billing_unit: "decisions", billing_quantity: 2, actual_cost_micros: 12)
    Ai::UsageMeter.finish!(user: @user, reservation: reservation, target: target, response: response, duration_ms: 7, attempts: 1)
    assert_equal [14, 12, 12, 9, 0, 2], reservation.reload.values_at(:estimated_cost_micros, :actual_cost_micros,
      :accounted_cost_micros, :input_tokens, :output_tokens, :billing_quantity)
  end

  test "reported usage, reserved estimates, actual costs and simulated results stay separate" do
    usage("S1", true, input_tokens: 13, output_tokens: 0, usage_reported: true, estimated_tokens: 18, actual_cost_micros: 2,
      estimated_cost_micros: 3, estimated_billing_unit: "decisions", estimated_billing_quantity: 3,
      billing_unit: "decisions", billing_quantity: 2, decision_confidence: 0.9)
    usage("S1", true, status: "error", error_code: "quota", duration_ms: 15)
    usage("S1", false, status: "blocked", error_code: "rate_limited", provider_attempts: 0, duration_ms: nil)
    usage("S2", true)
    usage("S1", true, user: create(:onboarded_user))
    usage("S1", true, runtime_environment: "different")
    usage("S1", true, created_at: 100.days.ago)
    report = Ai::LayerMetrics.for(@user, "S1").deep_symbolize_keys
    sim = report[:simulated]
    assert_equal [2, 1, 1, 1, 0.5, 10.0], [sim[:requests], sim[:successes], sim[:failures], sim[:quota_exhausted], sim[:success_rate], sim.dig(:latency_ms, :p50)]
    assert_equal [nil, nil, nil, nil, nil, 0.9], sim.values_at(:input_tokens, :output_tokens, :estimated_tokens, :actual_cost_micros, :estimated_cost_micros, :mean_confidence)
    assert_equal({decisions: 2}, sim[:billing_units])
    assert_equal({decisions: 3}, sim[:estimated_billing_units])
    assert_nil sim[:classification_accuracy]
    assert_equal [0, 1, 1, nil, nil], report[:live].values_at(:requests, :rate_limited, :blocked, :actual_cost_micros, :success_rate)
    assert_equal 2, report[:history].sum { |day| day[:requests] }
    assert_equal [nil, nil, nil], report[:history].find { |day| day[:simulated] }.values_at(:actual_cost_micros, :estimated_cost_micros, :input_tokens)
  end

  test "daily and tier totals distinguish a reported zero, a retried estimate and an unconfirmed attempt" do
    exact = {usage_reported: true, input_tokens: 0, output_tokens: 0, actual_cost_micros: 0, estimated_cost_micros: 2}
    usage("S2", false, **exact)
    usage("S2", false, status: "blocked", provider_attempts: 0)
    totals = -> {
      report = Ai::LayerMetrics.for(@user, "S2").deep_symbolize_keys
      [report[:live], report[:history].sole].map { |row| row.values_at(:input_tokens, :output_tokens, :actual_cost_micros, :estimated_cost_micros) }
    }
    assert_equal [[0, 0, 0, 2]] * 2, totals.call
    usage("S2", false, **exact.merge(provider_attempts: 2, actual_cost_micros: 1))
    assert_equal [[nil, nil, nil, 4]] * 2, totals.call
    usage("S2", false, status: "error", provider_attempts: nil)
    assert_equal [[nil, nil, nil, nil]] * 2, totals.call
  end

  test "only the originating layer receives a promotion when a later holdout succeeds" do
    start = Time.utc(2026, 3, 15)
    records = {}
    check = lambda do |tier, proposal, event_id|
      previous = Date.current.beginning_of_month.prev_month
      snapshot = {missing_valuations: 0, monthly: [
        {month: previous.prev_month, net: -1, expenses: 1}, {month: previous, net: -2, expenses: 2}
      ]}
      @user.with_lock { Finance::InsightPatterns.observe(@user, snapshot, tier: tier, proposal: proposal, usage_event_id: event_id) }
    end
    travel_to(start) do
      %w[S2 S3].zip(Finance::InsightPatterns::KEYS).each do |tier, key|
        records[tier] = usage(tier, true)
        check.call(tier, key, records[tier].id)
      end
    end
    travel_to(start + 3.months) do
      check.call(nil, nil, nil)
      %w[S2 S3].zip(Finance::InsightPatterns::KEYS).each do |tier, key|
        assert_equal records[tier].id, Finance::Knowledge.head(@user, key).origin_usage_event_id
        report = Ai::LayerMetrics.for(@user, tier)
        assert_equal 1, report[:simulated][:learning_promotions]
        assert_equal 0, report[:live][:learning_promotions]
      end
    end
  end

  test "independent ledger review measures applied predictions, promotion and subsequent deterministic use" do
    origin = usage("S1", true)
    merchant = "Zorblax Atelier"
    rows = (1..3).map do |i|
      csv = StringIO.new("Date,Description,Amount\n2026-01-0#{i},#{merchant},-#{i}.00\n")
      csv.define_singleton_method(:original_filename) { "synthetic.csv" }
      Finance::StatementImporter.new(user: @user, file: csv, currency: "USD").call
      @user.finance_transactions.order(:id).last
    end
    ledger = Finance::Ledger.new(@user)
    ledger.apply_ai_categories([{ids: rows.map(&:id), category: "Shopping"}], model: "gemini_decisions", usage_event_id: origin.id)
    rows.each do |entry|
      ledger.update(entry.reload, {category: "Shopping"}, verify_category: true)
      checkpoint = Finance::Knowledge.head(@user, "zorblax atelier")
      FinanceKnowledgeJob.perform_now(@user.id, checkpoint.version) if checkpoint.state == "validated"
    end
    ledger.update(rows.last.reload, {category: "Shopping"}, verify_category: true)
    report = Ai::LayerMetrics.for(@user, "S1").deep_symbolize_keys
    assert_equal [3, 1.0, 1], report[:simulated].values_at(:validated_outcomes, :classification_accuracy, :learning_promotions)
    assert_equal 3, report[:history].sum { |day| day[:external_decisions] }
    assert_equal origin.id, Finance::Knowledge.head(@user, "zorblax atelier").origin_usage_event_id
    csv = StringIO.new("Date,Description,Amount\n2026-02-01,#{merchant},-8.40\n")
    csv.define_singleton_method(:original_filename) { "synthetic.csv" }
    Finance::StatementImporter.new(user: @user, file: csv, currency: "USD").call
    days = Ai::LayerMetrics.for(@user, "S1")[:history]
    assert_equal 1, days.sum { |day| day[:learned_decisions] }
    assert_equal 1, days.sum { |day| day[:s0_decisions] }
  end
end
