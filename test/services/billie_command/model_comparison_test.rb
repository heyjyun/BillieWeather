require "minitest/autorun"
require_relative "../../../app/services/billie_command/evals/model_comparison"

class BillieCommandModelComparisonTest < Minitest::Test
  Comparison = BillieCommand::Evals::ModelComparison

  def row(id, match, cost = 3, **attrs)
    {case_id: id, cached: false, intent_match: match, cost_micros: cost, cost_kind: "actual"}.merge(attrs)
  end

  def test_comparison_tokens_bind_the_exact_labeled_input_without_emitting_its_contents
    sample = Data.define(:id, :text, :expect) { def expected_intent = expect["intent"] }
    item = sample.new(id: "synthetic-name", text: "synthetic question", expect: {"status" => "plan", "intent" => "spending.query"})
    token = Comparison.case_token(item, "v1")
    assert_match(/\A[0-9a-f]{64}\z/, token)
    assert_equal token, Comparison.case_token(item, "v1")
    refute_equal token, Comparison.case_token(item.with(text: "changed question"), "v1")
    refute_equal token, Comparison.case_token(item.with(expect: {"status" => "abstain"}), "v1")
    refute_equal token, Comparison.case_token(item, "v2")
    assert_equal({intent_match: true}, Comparison.score(item, {"steps" => [{"intent" => "spending.query"}]}))
    assert_equal({intent_match: false}, Comparison.score(item, {}))
    assert_equal({intent_match: nil}, Comparison.score(item.with(expect: {"status" => "abstain"}), {}))
  end

  def test_pairs_by_id_and_separates_cache_hits_from_live_and_unknown_modes
    ids = %w[a b c d e]
    baseline = [row("a", false), row("b", true), row("c", true, 0, cached: true, cost_kind: "none"),
                row("d", false, 0, cached: true, cost_kind: "none"), row("e", nil, nil, cached: nil)]
    candidate = [row("d", true), row("a", true), row("b", false), row("e", true),
                 row("c", true, 0, cached: true, cost_kind: "none")].map { |record| record.transform_keys(&:to_s) }
    report = Comparison.compare(case_ids: ids, baseline: baseline, candidate: candidate)
    assert report[:complete]
    assert_equal [5, 1, 1], report[:paired].values_at(:observed, :mixed_mode, :unknown_mode)
    assert_equal [2, 2, 1, 1], report[:paired][:live].values_at(:cases, :scoreable, :intent_improved, :intent_regressed)
    assert_equal 1, report[:paired][:cached][:intent_unchanged]
    assert_equal 0, report[:paired][:cached][:candidate_cost][:total_micros]
    assert_equal 6, report[:paired][:live][:candidate_cost][:total_micros]
  end

  def test_missing_cases_failed_attempts_and_unknown_costs_are_reported_separately
    baseline = [row("a", true), row("b", nil, 7, error: "timeout"), row("c", false)]
    candidate = [row("a", true, nil, error: "invalid_result"), row("b", true, 4, cost_kind: "estimated")]
    report = Comparison.compare(case_ids: %w[a b c], baseline: baseline, candidate: candidate)
    refute report[:complete]
    assert_equal ["c"], report[:candidate][:missing_ids]
    assert_equal [2, 0, 1, 1], report[:paired][:live].values_at(:cases, :scoreable, :new_failures, :recovered)
    before = report[:baseline][:by_mode][:live]
    after = report[:candidate][:by_mode][:live]
    assert_equal 7, before[:failed_cost][:total_micros]
    assert_equal 4, after[:completed_cost][:known_estimated_micros]
    assert_equal 1, after[:failed_cost][:unknown_cases]
    assert_nil after[:cost][:total_micros]
    assert_nil report[:paired][:live][:candidate_cost][:total_micros]
  end

  def test_missing_observation_is_distinct_from_free_or_unreported_execution
    report = Comparison.compare(case_ids: ["a"], baseline: [], candidate: [{case_id: "a", error: "refused"}])
    assert_equal 0, report[:paired][:observed]
    assert_equal ["a"], report[:baseline][:missing_ids]
    assert_empty report[:candidate][:missing_ids]
    assert_equal 1, report[:candidate][:by_mode][:unknown][:failures]
    assert_nil report[:candidate][:by_mode][:unknown][:cost][:total_micros]
  end

  def test_refuses_duplicate_ids_unpaired_samples_bad_flags_and_invalid_costs
    [ [%w[a a], [], []], [[], [], []], [%w[a], [row("a", true), row("a", false)], []],
      [%w[a], [], [row("extra", true)]], [%w[a], [row("a", true, -1)], []],
      [%w[a], [row("a", true, 2, cost_kind: "none")], []], [%w[a], [row("a", "yes")], []] ].each do |ids, before, after|
      assert_raises(ArgumentError) { Comparison.compare(case_ids: ids, baseline: before, candidate: after) }
    end
    oversized = (0..Comparison::MAX_CASES).lazy.map { |i| "c#{i}" }
    assert_raises(ArgumentError) { Comparison.compare(case_ids: oversized, baseline: [], candidate: []) }
  end
end
