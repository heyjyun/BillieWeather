require "test_helper"

# All evaluations here are MOCKED offline evaluators returning synthetic aggregates. No provider is called.
class Ai::InstructionOptimizationTest < ActiveSupport::TestCase
  Opt = Ai::InstructionOptimization
  Registry = Ai::InstructionRegistry
  CLAUSE = Opt::GUIDANCE.fetch("wrong_explanation")

  def signal(n, owner, failure: "wrong_explanation", **extra)
    {"signal_id" => "sig-#{n}", "status" => "validated", "scope" => "global", "consent" => "granted", "owner_ref" => "owner-#{owner}",
     "failure" => failure, "instruction_id" => "general_answer", "instruction_version" => Registry.active("general_answer").version,
     "observations" => {"evidence_present" => true, "explanation_correct" => false}, "regression_refs" => ["syn-explain-#{n}"]}.merge(extra)
  end

  # Mocked evaluator: the reviewed clause fixes two explanation cases and costs a few tokens.
  def evaluator(cases: 40, base_correct: 36, gain: 2, safety: 0)
    lambda do |text|
      improved = text.include?(CLAUSE)
      {cases: cases, correct: base_correct + (improved ? gain : 0), safety_failures: improved ? safety : 0,
       input_tokens: 1000 + (improved ? 30 : 0), cost_micros: 900 + (improved ? 20 : 0), latency_ms_p95: 800}
    end
  end

  def sealed(evaluator = self.evaluator, lineage: ["syn-heldout-1"])
    calls = []
    split = Opt::SealedSplit.new(->(text) {
      calls << text
      evaluator.call(text)
    }, lineage.map { |r| Digest::SHA256.hexdigest(r) })
    [split, calls]
  end

  test "a validated recurring explanation failure yields a qualified candidate awaiting reviewed promotion" do
    heldout, calls = sealed
    generator_args = nil
    generator = ->(**args) {
      generator_args = args
      Opt.guidance_generator.call(**args)
    }
    signals = [signal(1, "a"), signal(2, "b"), signal(3, "c"), signal(4, "c")]
    result = Opt.run(signals, generator: generator, regression: evaluator, heldout: heldout, on: Date.new(2026, 12, 4))
    assert_equal 4, result[:accepted]
    candidate = result[:candidates].sole
    assert_equal "approved", candidate[:status], candidate[:reasons].inspect
    assert_equal({regression: 38, heldout: 38}, candidate[:measured].transform_values { |a| a[:correct] })
    assert_equal %i[parent failure development_refs].sort, generator_args.keys.sort, "the generator never sees the sealed split"
    refute generator_args.value?(heldout)
    assert_equal 2, calls.size, "held-out text evaluation is aggregate only: baseline and candidate"
    record = candidate[:record]
    assert_equal ["candidate", "testing", "approved"], record["transitions"].map { |t| t["to"] }
    assert_equal Registry.active("general_answer").sha256, record["parent_sha256"]
    refute_includes candidate[:text], "sig-"
    refute_includes candidate[:text], "owner-"

    # The record loads through the real registry, is not served until review, then promotes and rolls back.
    Dir.mktmpdir do |dir|
      root = Pathname(dir)
      FileUtils.cp_r(Rails.root.join("config/baie_instructions/."), root)
      list = JSON.parse(root.join("registry.json").read) + [record]
      Opt.write(root, list, {[record["id"], record["version"]] => candidate[:text]})
      assert_equal Registry.active("general_answer").version, Registry.select(Registry.load(root), Registry::BINDINGS)["general_answer"].version
      promoted = Opt.promote(list, id: "general_answer", version: record["version"], review: "review-1")
      Opt.write(root, promoted)
      entry = Registry.select(Registry.load(root), Registry::BINDINGS)["general_answer"]
      assert_includes entry.text, CLAUSE
      assert_equal({action: "keep"}, Opt.monitor(entry, baseline: {eligible_tasks: 200, recurrences: 10}, observed: {eligible_tasks: 200, recurrences: 4}))
      verdict = Opt.monitor(entry, baseline: {eligible_tasks: 200, recurrences: 4}, observed: {eligible_tasks: 100, recurrences: 9})
      assert_equal "rollback", verdict[:action]
      rollback = Registry.parse_rollback(verdict[:setting].delete_prefix("BILLIE_INSTRUCTION_ROLLBACK="))
      assert_equal Registry.active("general_answer").text, Registry.select(Registry.load(root), Registry::BINDINGS, rollback)["general_answer"].text
      Opt.write(root, Opt.revoke(promoted, id: "general_answer", version: record["version"], review: "review-2", monitor_id: "m1"))
      assert_equal Registry.active("general_answer").version, Registry.select(Registry.load(root), Registry::BINDINGS)["general_answer"].version
    end
  end

  test "regressions, safety losses and lineage overlap are rejected" do
    held, = sealed(evaluator(gain: -1))
    rejected = Opt.run([signal(1, "a"), signal(2, "b"), signal(3, "c")], regression: evaluator, heldout: held)[:candidates].sole
    assert_equal "rejected", rejected[:status]
    assert_includes rejected[:reasons], "heldout_regression"
    assert_equal ["candidate", "testing", "rejected"], rejected[:record]["transitions"].map { |t| t["to"] }

    held, = sealed
    unsafe = Opt.run([signal(1, "a"), signal(2, "b"), signal(3, "c")], regression: evaluator(safety: 1), heldout: held)[:candidates].sole
    assert_includes unsafe[:reasons], "regression_safety_loss"

    held, = sealed(lineage: ["syn-explain-2"])
    overlap = Opt.run([signal(1, "a"), signal(2, "b"), signal(3, "c")], regression: evaluator, heldout: held)[:candidates].sole
    assert_includes overlap[:reasons], "lineage_overlap"

    held, = sealed(evaluator(cases: 10, base_correct: 6))
    thin = Opt.run([signal(1, "a"), signal(2, "b"), signal(3, "c")], regression: evaluator(cases: 10, base_correct: 6), heldout: held)[:candidates].sole
    assert_includes thin[:reasons], "insufficient_regression_evidence"

    held, = sealed(evaluator(gain: 0))
    flat = Opt.run([signal(1, "a"), signal(2, "b"), signal(3, "c")], regression: evaluator(gain: 0), heldout: held)[:candidates].sole
    assert_includes flat[:reasons], "no_improvement"
  end

  test "raw, personal, unconsented or single-owner feedback never produces a candidate" do
    held, calls = sealed
    raw = [signal(1, "a").merge("text" => "my Chase 4417 balance is wrong"), signal(2, "b", "scope" => "personal"),
      signal(3, "c", "consent" => "withdrawn"), signal(4, "d", "status" => "pending")]
    result = Opt.run(raw, regression: evaluator, heldout: held)
    assert_equal [0, 4], result.values_at(:accepted, :dropped)
    one_owner = Opt.run([signal(1, "a"), signal(2, "a"), signal(3, "a"), signal(4, "a")], regression: evaluator, heldout: held)
    assert_empty one_owner[:candidates], "one owner cannot create a recurring pattern"
    assert_empty calls
  end

  test "each failure goes to its component: regression cases for parser, entity and retrieval; defect reports otherwise" do
    held, calls = sealed
    make = ->(failure, observations, prefix) {
      3.times.map { |i| signal("#{prefix}#{i}", "#{prefix}#{i}", :failure => failure, "observations" => observations) }
    }
    signals = make.call("wrong_intent", {"parser_route" => true, "intent_correct" => false}, "p") +
      make.call("wrong_entity", {"entity_correct" => false}, "e") +
      make.call("missing_evidence", {"evidence_present" => false}, "r") +
      make.call("wrong_calculation", {"calculation_correct" => false}, "k") +
      make.call("crash", {"exception" => true}, "x")
    result = Opt.run(signals, regression: evaluator, heldout: held)
    assert_empty result[:candidates]
    assert_equal %w[deterministic_parser entity_resolution retrieval], result[:regressions].map { |r| r[:component] }.sort
    assert_equal %w[calculation code_defect], result[:defects].map { |r| r[:component] }.sort
    assert result[:regressions].all? { |r| r[:synthetic_refs].all? { |ref| ref.start_with?("syn-") } }
    assert_empty calls, "no evaluation runs for non-instruction components"
  end

  test "a global candidate containing an account number, a name or a balance is rejected" do
    assert_raises(Opt::PrivateContent) { Opt.assert_global_safe!("Treat account 4417123412341234 as checking.") }
    assert_raises(Opt::PrivateContent) { Opt.assert_global_safe!("The balance is $2,450.10 today.") }
    assert_raises(Opt::PrivateContent) { Opt.assert_global_safe!("Balance 2450.10") }
    assert_raises(Opt::PrivateContent) { Opt.assert_global_safe!("Ask Jordan Avery before paying.", private_terms: ["Jordan Avery"]) }
    assert_raises(Opt::PrivateContent) { Opt.assert_global_safe!({"pattern" => "mail me at a@b.example"}) }
    assert_equal "Name the period and currency.", Opt.assert_global_safe!("Name the period and currency.", private_terms: ["Jordan Avery"])

    held, calls = sealed
    leaky = ->(parent:, **) { "#{parent.text}Remember account 4417 1234 for Jordan Avery.\n" }
    result = Opt.run([signal(1, "a"), signal(2, "b"), signal(3, "c")], generator: leaky, regression: evaluator, heldout: held,
      private_terms: ["Jordan Avery"])
    candidate = result[:candidates].sole
    assert_equal "rejected", candidate[:status]
    assert_match(/\Aprivate_content:/, candidate[:reasons].sole)
    assert_nil candidate[:record]
    assert_empty calls
  end
end
