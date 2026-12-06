require "test_helper"

class Ai::InstructionRegistryTest < ActiveSupport::TestCase
  Registry = Ai::InstructionRegistry

  def with_copy
    Dir.mktmpdir do |dir|
      root = Pathname(dir)
      FileUtils.cp_r(Rails.root.join("config/baie_instructions/."), root)
      yield root
    end
  end

  def records(root) = JSON.parse(root.join("registry.json").read)

  def save(root, list) = root.join("registry.json").write(JSON.pretty_generate(list))

  def revision(root, id, version, text, **fields)
    root.join(id).mkpath
    root.join(id, "#{version}.txt").write(text)
    parent = records(root).find { |r| r["id"] == id && r["status"] == "active" }
    {"id" => id, "version" => version, "status" => "candidate", "scope" => parent["scope"], "requires" => parent["requires"],
     "parent" => parent["version"], "parent_sha256" => parent["sha256"], "rollback_to" => nil,
     "provenance" => {"source" => "test"}, "sha256" => Digest::SHA256.hexdigest(text),
     "transitions" => [{"to" => "candidate", "on" => "2026-12-03", "evidence" => "review:test"}], "evaluations" => []}.merge(fields.transform_keys(&:to_s))
  end

  def evaluation(id, split, verdict = "qualified")
    {"id" => id, "on" => "2026-12-03", "suite" => "offline", "split" => split, "cases" => 40, "correct" => 39, "safety_failures" => 0, "verdict" => verdict}
  end

  test "actual command and conversation entry points consume the active reviewed revisions" do
    assert_same Registry.active("financial_agent").text, Ai::Agent::INSTRUCTIONS
    assert_same Registry.active("general_answer").text, Finance::AskBillieGlobal::GENERAL_INSTRUCTIONS
    assert_same Registry.active("receivables_guidance").text, Finance::AskBillieGlobal::RECEIVABLES_INSTRUCTIONS
    assert_same Registry.active("monthly_observation").text, Finance::CloudLearning::INSTRUCTIONS
    assert_equal Registry.active("command_plan").version, BillieCommand::SystemTwo::PromptCompiler::VERSION
    assert_includes BillieCommand::SystemTwo::PromptCompiler::CORE, BillieCommand::Registry::PERIODS.join(", ")
    assert_raises(KeyError) { Registry.active("../../user_input") }
    assert_raises(KeyError) { Registry.bind("Finance::Undeclared::INSTRUCTIONS") }
  end

  test "every source that reads instruction text is a declared binding with compatible scope and capabilities" do
    callers = Dir[Rails.root.join("app/**/*.rb")].select { |f| File.read(f).match?(/InstructionRegistry\.(active|bind)\(/) }
      .map { |f| Pathname(f).relative_path_from(Rails.root).to_s } - ["app/services/ai/instruction_registry.rb"]
    assert_equal callers.sort, Registry::BINDINGS.map(&:source).uniq.sort
    Registry::BINDINGS.each do |binding|
      entry = Registry.active(binding.id)
      assert_empty binding.scope - entry.scope, binding.entry_point
      assert_empty entry.requires - binding.capabilities, binding.entry_point
    end
    assert_equal Registry::STATES, %w[candidate testing approved active rejected revoked]
    Registry::REVISIONS.each_value do |entry|
      assert entry.baseline?, "only pre-registry baselines may be active without an evaluation"
      assert_equal [{"to" => "active", "on" => "2026-12-03", "evidence" => "baseline"}], entry.transitions
    end
  end

  test "altered content cannot load as a reviewed revision" do
    with_copy do |root|
      root.join("financial_agent", "2026-12-03.1.txt").write("unreviewed")
      assert_raises(ArgumentError) { Registry.load(root) }
    end
  end

  test "lifecycle transitions are enforced and approval needs qualified regression and held-out evidence" do
    with_copy do |root|
      parent = Registry.active("general_answer")
      text = "#{parent.text}Keep answers short.\n"
      base = records(root)
      skip_ahead = revision(root, "general_answer", "2026-12-04.1", text, status: "approved",
        transitions: [{"to" => "candidate", "on" => "2026-12-04", "evidence" => "review:t"}, {"to" => "approved", "on" => "2026-12-04", "evidence" => "evaluation:e1"}],
        evaluations: [evaluation("e1", "regression"), evaluation("e2", "heldout")])
      save(root, base + [skip_ahead])
      assert_raises(ArgumentError, "candidate cannot skip testing") { Registry.load(root) }

      one_split = skip_ahead.merge("transitions" => skip_ahead["transitions"].dup.insert(1, {"to" => "testing", "on" => "2026-12-04", "evidence" => "evaluation:e1"}),
        "evaluations" => [evaluation("e1", "regression")])
      save(root, base + [one_split])
      assert_raises(ArgumentError, "approval requires a held-out evaluation") { Registry.load(root) }

      approved = one_split.merge("evaluations" => [evaluation("e1", "regression"), evaluation("e2", "heldout")],
        "transitions" => one_split["transitions"][0..1] + [{"to" => "approved", "on" => "2026-12-04", "evidence" => "evaluation:e2"}])
      save(root, base + [approved])
      loaded = Registry.load(root)
      assert_equal "approved", loaded[["general_answer", "2026-12-04.1"]].status
      selected = Registry.select(loaded, Registry::BINDINGS)
      assert_equal parent.version, selected["general_answer"].version, "an approved candidate is never served before reviewed activation"
      assert_raises(ArgumentError, "a never-active revision cannot be selected by rollback") do
        Registry.select(loaded, Registry::BINDINGS, {"general_answer" => "2026-12-04.1"})
      end

      unreviewed = approved.merge("status" => "active", "rollback_to" => parent.version,
        "transitions" => approved["transitions"] + [{"to" => "active", "on" => "2026-12-04", "evidence" => "evaluation:e2"}])
      save(root, base + [unreviewed])
      assert_raises(ArgumentError, "activation is a reviewed change") { Registry.load(root) }

      promoted = Ai::InstructionOptimization.promote(base + [approved], id: "general_answer", version: "2026-12-04.1", review: "owner-review-1")
      save(root, promoted)
      loaded = Registry.load(root)
      selected = Registry.select(loaded, Registry::BINDINGS)
      assert_equal "2026-12-04.1", selected["general_answer"].version
      assert_equal text, selected["general_answer"].text
      assert_equal [[parent.version, "approved"], ["2026-12-04.1", "active"]], loaded.values.select { |e| e.id == "general_answer" }.map { |e| [e.version, e.status] }
      # Immediate rollback: the retained predecessor serves again without any manifest change.
      rolled = Registry.select(loaded, Registry::BINDINGS, Registry.parse_rollback("general_answer@#{parent.version}"))
      assert_equal parent.text, rolled["general_answer"].text

      no_rollback = promoted.map { |r| (r["version"] == "2026-12-04.1") ? r.merge("rollback_to" => nil) : r }
      save(root, no_rollback)
      assert_raises(ArgumentError, "an active successor must name a retained rollback") { Registry.load(root) }

      revoked = Ai::InstructionOptimization.revoke(promoted, id: "general_answer", version: "2026-12-04.1", review: "owner-review-2", monitor_id: "m1")
      save(root, revoked)
      loaded = Registry.load(root)
      assert_equal "revoked", loaded[["general_answer", "2026-12-04.1"]].status
      assert_equal parent.version, Registry.select(loaded, Registry::BINDINGS)["general_answer"].version
      assert_raises(ArgumentError, "a revoked revision can never be selected") do
        Registry.select(loaded, Registry::BINDINGS, {"general_answer" => "2026-12-04.1"})
      end
    end
  end

  test "scope, capabilities, growth and duplication are refused" do
    with_copy do |root|
      base = records(root)
      parent = Registry.active("general_answer")
      grown = revision(root, "general_answer", "2026-12-04.2", parent.text + ("x" * 2000))
      save(root, base + [grown])
      assert_raises(ArgumentError, "uncontrolled growth") { Registry.load(root) }

      duplicate = revision(root, "general_answer", "2026-12-04.3", Registry.active("financial_agent").text)
      save(root, base + [duplicate])
      assert_raises(ArgumentError, "duplicated instruction text") { Registry.load(root) }

      save(root, base.map { |r| (r["id"] == "general_answer") ? r.merge("scope" => ["poetry"]) : r })
      assert_raises(ArgumentError) { Registry.load(root) }

      # A revision that needs tools cannot serve an entry point that supplies only text.
      save(root, base.map { |r| (r["id"] == "general_answer") ? r.merge("requires" => ["tools"]) : r })
      assert_raises(ArgumentError) { Registry.select(Registry.load(root), Registry::BINDINGS) }
      save(root, base.map { |r| (r["id"] == "general_answer") ? r.merge("scope" => ["complex_reasoning"]) : r })
      assert_raises(ArgumentError) { Registry.select(Registry.load(root), Registry::BINDINGS) }
    end
    assert_raises(ArgumentError) { Registry.parse_rollback("general_answer@../../etc") }
  end
end
