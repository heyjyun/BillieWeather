require "test_helper"

class Finance::InsightMetricsTest < ActiveSupport::TestCase
  setup { @user = create(:onboarded_user) }

  def insight(**attrs)
    Finance::Insight.create!(user: @user, source: "rules", kind: "general", content: {}, generated_at: Time.current, **attrs)
  end

  def revision(state:, version:, source: "evaluation", match_key: "pattern/net_outflow", evidence: [])
    Finance::KnowledgeRevision.create!(user: @user, version: version, match_key: match_key, category_id: nil,
      state: state, source: source, evidence: evidence, expires_at: 30.days.from_now)
  end

  test "helpfulness_report counts ratings from assistant_state across profiles, with reason breakdowns" do
    profile = Finance::Profile.find_or_create_by!(user: @user)
    i1, i2, i3 = insight, insight, insight
    Finance::AssistantFeedback.apply(profile, "insight_rating:#{i1.id}", {"rating" => "helpful", "reasons" => ["accurate_information"]})
    Finance::AssistantFeedback.apply(profile, "insight_rating:#{i2.id}", {"rating" => "not_helpful", "reasons" => ["incorrect_information"]})
    Finance::AssistantFeedback.apply(profile, "insight_rating:#{i3.id}", {"rating" => "not_helpful", "reasons" => ["too_repetitive"]})

    report = Finance::InsightMetrics.helpfulness_report
    assert_equal 1, report[:helpful]
    assert_equal 2, report[:not_helpful]
    assert_in_delta 33.3, report[:helpful_ratio], 0.1
    assert_equal 50.0, report[:accuracy_proxy_pct]
    assert_equal 50.0, report[:repetition_pct]
    assert_nil report[:relevance_gap_pct]
    assert_equal 1, report[:negative_reasons]["incorrect_information"]
    assert_equal 1, report[:negative_reasons]["too_repetitive"]
    assert_equal 1, report[:positive_reasons]["accurate_information"]
    assert_equal false, report[:windowed]
  end

  test "helpfulness_report returns nil ratios rather than dividing by zero when there is no data" do
    report = Finance::InsightMetrics.helpfulness_report
    assert_equal 0, report[:helpful]
    assert_nil report[:helpful_ratio]
    assert_nil report[:accuracy_proxy_pct]
  end

  test "action_completion_report counts InsightEvent occurrences, not the insight's current state" do
    card = insight
    Finance::InsightEvent.record!(card, "action_initiated")
    Finance::InsightEvent.record!(card, "action_initiated")
    Finance::InsightEvent.record!(card, "action_completed")

    report = Finance::InsightMetrics.action_completion_report(from: 1.day.ago, to: Time.current)
    assert_equal 2, report[:initiated]
    assert_equal 1, report[:completed]
    assert_equal 0, report[:failed]
    assert_equal 50.0, report[:completion_rate_pct]
  end

  test "action_completion_report only counts events inside the given window" do
    card = insight
    Finance::InsightEvent.record!(card, "action_initiated", occurred_at: 10.days.ago)
    report = Finance::InsightMetrics.action_completion_report(from: 1.day.ago, to: Time.current)
    assert_equal 0, report[:initiated]
    assert_nil report[:completion_rate_pct]
  end

  test "verified_outcomes_report reflects the current outcome_state distribution across cards, excluding loan_servicing" do
    insight(outcome_state: "pending")
    insight(outcome_state: "observed")
    insight(outcome_state: "verified")
    Finance::Insight.create!(user: @user, source: "rules", kind: "loan_servicing", content: {}, generated_at: Time.current, outcome_state: "verified")

    report = Finance::InsightMetrics.verified_outcomes_report
    assert_equal 3, report[:eligible]
    assert_equal 1, report[:verified]
    assert_in_delta 33.3, report[:verified_rate_pct], 0.1
  end

  test "candidate_learning_report counts acceptance (candidate/shadow -> active) and rollback (source rollback) from KnowledgeRevision" do
    revision(state: "candidate", version: 1)
    revision(state: "shadow", version: 2)
    revision(state: "active", version: 3)
    revision(state: "revoked", source: "rollback", version: 4)
    revision(state: "active", source: "correction", version: 5)

    report = Finance::InsightMetrics.candidate_learning_report(from: 1.day.ago, to: Time.current)
    assert_equal 2, report[:candidates_created]
    assert_equal 2, report[:accepted]
    assert_equal 1, report[:rollbacks]
    assert_equal 1, report[:corrections]
    assert_in_delta 50.0, report[:acceptance_rate_pct], 0.1
  end

  test "sync_report is honest that there is no sync telemetry available, rather than inventing a number" do
    report = Finance::InsightMetrics.sync_report
    assert_equal false, report[:available]
  end

  test "ai_usage_report reads only Ai::UsageEvent rows for the insights task, within the window" do
    Ai::UsageEvent.create!(user: @user, route: "managed", provider: "baie", task: Ai::Tasks::INSIGHTS, status: "ok",
      input_tokens: 100, output_tokens: 50, cost_micros: 42, duration_ms: 800, created_at: Time.current)
    Ai::UsageEvent.create!(user: @user, route: "managed", provider: "baie", task: Ai::Tasks::CHAT, status: "ok",
      input_tokens: 999, output_tokens: 999, cost_micros: 999, duration_ms: 999, created_at: Time.current)

    report = Finance::InsightMetrics.ai_usage_report(from: 1.day.ago, to: Time.current)
    assert_equal 1, report[:requests]
    assert_equal 1, report[:ok]
    assert_equal 42, report[:cost_micros]
    assert_equal 100, report[:input_tokens]
  end

  test "summary assembles every sub-report without error" do
    result = Finance::InsightMetrics.summary
    assert result.key?(:helpfulness)
    assert result.key?(:action_completion)
    assert result.key?(:verified_outcomes)
    assert result.key?(:candidate_learning)
    assert result.key?(:sync)
    assert result.key?(:ai_usage)
  end
end
