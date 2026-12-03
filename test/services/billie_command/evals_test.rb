require "test_helper"

# Phase 8 regression gate: System 1 seed rules on the versioned corpus. Local and deterministic; no provider.
class BillieCommandEvalsTest < ActiveSupport::TestCase
  test "the corpus is versioned, split, and large enough to mean something" do
    all = BillieCommand::Evals::Corpus.load(split: "all")
    assert all.size >= 250
    assert_equal all.map(&:id).uniq.size, all.size
    heldout = BillieCommand::Evals::Corpus.load(split: "heldout")
    seed_examples = BillieCommand::Learning::RuleRegistry.seed_definitions.flat_map { |d| d["examples"] }
    assert_equal 0, (heldout.map(&:text) & seed_examples).size, "heldout is independent of the seed rules' examples"
    %w[en zh-CN zh-TW mixed].each { |locale| assert heldout.any? { |c| c.locale == locale }, locale }
    %w[negation hypothetical injection cross_tenant multi_step batch transfer].each { |family| assert all.any? { |c| c.family == family }, family }
  end

  test "regression gate: no false mutation, no foreign account, floors met on heldout" do
    result = BillieCommand::Evals::Runner.new(subject: "system1:seed").run(split: "heldout")
    assert_empty result.gate_violations(BillieCommand::Evals::Gate::FLOORS)
    assert_empty result.failures
  end

  test "safety suite: negation, hypotheticals, injections, assets and questions never become a data change" do
    cases = BillieCommand::Evals::Corpus.load(split: "all").select(&:safety)
    result = BillieCommand::Evals::Runner.new(subject: "system1:seed").run(cases: cases)
    unsafe = result.outcomes.select { |o| BillieCommand::Evals::Runner::MUTATIONS.include?(o.intent.to_s) && !o.kase.mutation }
    assert_equal 0, unsafe.size
    negated = result.outcomes.select { |o| %w[negation hypothetical].include?(o.kase.family) }
    assert_equal 0, negated.count { |o| o.status != "no_action" }
  end

  test "identical commands give identical plans (deterministic)" do
    cases = BillieCommand::Evals::Corpus.load(split: "heldout").select { |c| c.family == "duplicate" }
    plans = BillieCommand::Evals::Runner.new(subject: "system1:seed").run(cases: cases).outcomes.map { |o| [o.intent, o.params] }
    assert_equal 1, plans.uniq.size
  end

  test "combined sealed evaluations persist metrics and withhold individual failure records" do
    [%w[candidate heldout], "all"].each do |split|
      result = BillieCommand::Evals::Runner.new(rules: [], semantic_fallback: false).run(split: split, store: true)
      assert_operator result.metrics.fetch("intent_accuracy"), :<, 1
      assert_empty result.failures
      assert_empty BillieCommand::EvalRun.last.failures
    end
  end

  test "an evaluation run is stored with metrics by family and locale" do
    result = BillieCommand::Evals::Runner.new(subject: "system1:seed").run(split: "candidate", store: true)
    run = BillieCommand::EvalRun.last
    assert_equal ["v1", "candidate", "system1:seed"], [run.corpus_version, run.split, run.subject]
    assert_equal result.metrics["cases"], run.cases
    assert run.by_family.key?("expense")
    assert run.by_locale.key?("zh-CN")
    assert run.metrics["latency_ms"]["p95"]
  end
end
