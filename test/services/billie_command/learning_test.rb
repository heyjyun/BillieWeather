require "test_helper"
require "support/billie_method_stub"

# Phase 7: sanitization, sample collection, pattern discovery, candidate generation, rule lifecycle and the
# learning job. No AI provider is involved anywhere in learning.
class BillieCommandLearningTest < ActiveSupport::TestCase
  include BillieMethodStub

  setup do
    @user = create(:onboarded_user, usage_region: "US", time_zone: "Central Time (US & Canada)")
    @user.finance_bank_accounts.create!(manual: true, name: "Chase Sapphire", account_type: "credit_card", currency: "USD", last4: "1234")
    BillieCommand::Learning::RuleRegistry.invalidate!
  end

  teardown { BillieCommand::Learning::RuleRegistry.invalidate! }

  def sanitizer = BillieCommand::Learning::Sanitizer.new(account_names: ["Chase Sapphire", "Chase", "小蓝卡"])

  test "templates keep the shape of a command and drop everything that could identify the person" do
    result = sanitizer.call("昨天在星巴克花了12.5美元，用Chase尾号1234的信用卡。")
    assert_includes result.template, "[relative_date]"
    assert_includes result.template, "[merchant]"
    assert_includes result.template, "[amount] [currency]"
    assert_includes result.template, "[account_reference]"
    refute_match(/12\.5|1234|chase|星巴克|昨天/i, result.template)
    assert_equal %w[account_reference amount currency merchant relative_date].sort, result.slots.sort
    email = sanitizer.call("send 20 to me@example.com on 2026-11-30")
    refute_includes email.template, "example.com"
    assert_includes email.template, "[date]"
    assert_includes sanitizer.call("小蓝卡付咖啡6刀").template, "[account_reference]"
  end

  test "the residual check drops templates that still look identifying" do
    assert_nil BillieCommand::Learning::Sanitizer.new.call("x" * 200)
    refute BillieCommand::Learning::Sanitizer.new(account_names: ["Joint Account"]).safe?("pay rent with joint account")
    refute BillieCommand::Learning::Sanitizer.new.safe?("order 123 refund")
  end

  test "samples are personal by default; a global copy needs an allowed source" do
    request = BillieCommand::CommandRequest.create!(user: @user, request_id: SecureRandom.uuid, schema_version: "1.0", client: "web", status: "completed", route: "system2", locale: "zh-CN")
    plan = {"kind" => "plan", "steps" => [{"intent" => "transaction.create", "parameters" => {"amount" => "6.50", "account" => "acct_1"}}]}
    samples = BillieCommand::Learning::SampleCollector.record(request: request, text: "星巴克6.5用Chase Sapphire", plan: plan, outcome: :confirmed)
    assert_equal ["personal"], samples.map(&:scope)
    assert_equal @user.id, samples.first.user_id
    refute_match(/chase|6\.5/i, samples.first.template)
    assert samples.first.expires_at > 80.days.from_now
    assert_equal 0, BillieCommand::Sample.where(scope: "global").count, "cross-user learning is off by default"
    previous_setting = ENV["BILLIE_COMMAND_CROSS_USER_LEARNING"]
    ENV["BILLIE_COMMAND_CROSS_USER_LEARNING"] = "1"
    BillieCommand::Learning::SampleCollector.record(request: request, text: "午饭25刀", plan: plan, outcome: :confirmed)
    assert_equal 0, BillieCommand::Sample.where(scope: "global", user_id: nil).count
    BillieCommand::Learning::SampleCollector.record(request: request, text: "晚饭30刀", plan: plan, outcome: :system2)
    assert_equal 0, BillieCommand::Sample.where(scope: "global").count
    personal = samples.first
    legacy = personal.dup
    legacy.assign_attributes(scope: "global", user_id: nil)
    refute legacy.valid?
    legacy.save!(validate: false) # Historical row predating separate-consent enforcement.
    refute BillieCommand::Learning::Policy.global_scope.exists?(legacy.id)
    assert BillieCommand::Learning::Policy.global_scope.exists?(sample("curated synthetic sample", "net_worth.query").id)
  ensure
    ENV["BILLIE_COMMAND_CROSS_USER_LEARNING"] = previous_setting
  end

  test "stashed learning evidence stays with its original request and owner" do
    new_request = ->(owner) {
      BillieCommand::CommandRequest.create!(user: owner, request_id: SecureRandom.uuid, schema_version: "1.0", client: "web", status: "completed")
    }
    original = new_request.call(@user)
    other_request = new_request.call(@user)
    foreign = new_request.call(create(:onboarded_user))
    plan = {"learning" => {"template" => "[amount]", "digest" => Digest::SHA256.hexdigest("[amount]"), "slots" => ["amount"]},
            "steps" => [{"intent" => "transaction.create", "parameters" => {"amount" => "15"}}]}
    execution = original.executions.create!(user: @user, status: "committed", risk: "write", plan: plan, plan_digest: "b" * 64,
      expires_at: 1.day.from_now, idempotency_key: SecureRandom.uuid)
    collect = ->(request) {
      BillieCommand::Learning::SampleCollector.record_stashed(request: request, execution: execution, outcome: :confirmed)
    }
    assert_empty collect.call(foreign)
    assert_empty collect.call(other_request)
    assert_equal ["personal"], collect.call(original).map(&:scope)
    assert_equal execution.id, BillieCommand::Sample.sole.label.fetch("execution_id")
  end

  test "the synthetic train split seeds the global pool once (idempotent)" do
    added = BillieCommand::Learning::SampleCollector.seed_synthetic!
    assert added > 40
    assert_equal 0, BillieCommand::Learning::SampleCollector.seed_synthetic!
    assert BillieCommand::Sample.where(scope: "global", source: "synthetic", negative: true).exists?
    assert BillieCommand::Sample.where(scope: "global").all? { |s| s.user_id.nil? }
  end

  def sample(template, intent, negative: false, locale: "zh-CN")
    BillieCommand::Sample.create!(scope: "global", source: "synthetic", intent: intent, locale: locale, template: template,
      template_digest: Digest::SHA256.hexdigest(template), negative: negative)
  end

  test "discovery groups, dedupes, finds conflicts and proposes distinguishing keywords" do
    4.times { |i| sample("我的家底有多少 #{i}", "net_worth.query") }
    sample("我的家底有多少 0", "balance.query") # conflict with one template
    3.times { |i| sample("看看开支情况 #{i}", "spending.query") }
    sample("不要看家底", "none", negative: true)
    report = BillieCommand::Learning::PatternDiscovery.new(BillieCommand::Sample.all, known_keywords: ["净资产"]).call
    assert report.conflicts.any? { |c| c["intents"] == %w[balance.query net_worth.query] }
    assert_equal ["不要看家底"], report.negatives
    assert report.keywords.fetch("spending.query").any? { |k| k.include?("开支") }
    refute_includes report.keywords.values.flatten, "家底", "a term seen in a negative example is never proposed as such"
    refute report.groups.any? { |g| g.templates.include?("我的家底有多少 0") }, "a conflicting template is not used for learning"
  end

  test "candidates are validated data, deduplicated, and never outrank seed rules" do
    report = BillieCommand::Learning::PatternDiscovery::Report.new(groups: [], conflicts: [], negatives: [], keywords: {"net_worth.query" => ["家底"], "transaction.create" => ["报个账"]})
    created = BillieCommand::Learning::RuleGenerator.new(report).call
    assert_equal 2, created.size
    created.each do |rule|
      assert_equal "candidate", rule.status
      assert_equal "learned", rule.provenance["source"]
      assert rule.definition["priority"] < BillieCommand::Learning::RuleRegistry.seed_definitions.map { |d| d["priority"] }.min
      assert_equal "created", rule.events.sole.action
    end
    mutation = created.find { |r| r.intent == "transaction.create" }
    assert (%w[negation hypothetical quoted_only] - mutation.definition["forbid"]).empty?
    assert_empty BillieCommand::Learning::RuleGenerator.new(report).call, "same definitions are not generated twice"
  end

  test "a changed candidate baseline creates a new audited version and a failed audit can retry" do
    report = BillieCommand::Learning::PatternDiscovery::Report.new(groups: [], conflicts: [], negatives: [], keywords: {"net_worth.query" => ["家底"]})
    generator = BillieCommand::Learning::RuleGenerator.new(report)
    previous = generator.call.sole
    previous.update!(definition_digest: "historical-digest")
    assert_raises(RuntimeError) do
      stub_method(BillieCommand::RuleEvent, :create!, ->(**_) { raise "synthetic audit failure" }) { generator.call }
    end
    assert_equal [1], BillieCommand::Rule.where(rule_key: previous.rule_key).pluck(:version)
    revised = generator.call.sole
    assert_equal [2, "candidate", "created"], [revised.version, revised.status, revised.events.sole.action]
    assert_equal 1, previous.events.count
    assert_empty generator.call
  end

  test "invalid generated definitions are rejected" do
    assert_raises(BillieCommand::SystemOne::RuleDefinition::Invalid) do
      BillieCommand::SystemOne::RuleDefinition.validate!({"rule_key" => "bad_rule", "intent" => "transaction.create", "require" => [], "emit" => {"amount" => "$amount"}})
    end
    assert_raises(BillieCommand::SystemOne::RuleDefinition::Invalid) do
      BillieCommand::SystemOne::RuleDefinition.validate!({"rule_key" => "bad_rule", "intent" => "net_worth.query", "emit" => {"sql" => "=drop"}})
    end
    assert_raises(BillieCommand::SystemOne::RuleDefinition::Invalid) do
      BillieCommand::SystemOne::RuleDefinition.validate!({"rule_key" => "bad_rule", "intent" => "net_worth.query", "any_keywords" => ["x" * 41]})
    end
  end

  def learned_rule(intent: "net_worth.query", keywords: ["家底"], status: "candidate", version: 1, key: nil)
    base = BillieCommand::Learning::RuleRegistry.seed_definitions.find { |d| d["intent"] == intent }
    definition = BillieCommand::SystemOne::RuleDefinition.validate!(base.merge("rule_key" => key || "learned_test_#{SecureRandom.hex(3)}", "priority" => 40, "any_keywords" => keywords))
    BillieCommand::Rule.create!(rule_key: definition["rule_key"], version: version, intent: intent, locales: ["*"], status: status,
      risk_class: BillieCommand::Registry.fetch(intent).risk, definition: definition, definition_digest: BillieCommand::SystemOne::RuleDefinition.digest(definition).first(60) + version.to_s.rjust(4, "0"),
      provenance: {"source" => "learned"})
  end

  test "the lifecycle allows only defined transitions, always with a reason and an event" do
    lifecycle = BillieCommand::Learning::RuleLifecycle
    rule = learned_rule
    assert_raises(lifecycle::Refused) { lifecycle.transition!(rule, "active", reason: "skip ahead") }
    assert_raises(lifecycle::Refused) { lifecycle.transition!(rule, "evaluating", reason: " ") }
    lifecycle.transition!(rule, "evaluating", reason: "offline")
    lifecycle.transition!(rule, "shadow", reason: "passed")
    lifecycle.transition!(rule, "eligible", reason: "policy met")
    lifecycle.transition!(rule, "active", reason: "read rule")
    assert_equal %w[created evaluated shadowed promoted activated] - ["created"], rule.events.order(:id).pluck(:action)
    mutation = learned_rule(intent: "transaction.create", keywords: ["报个账"], status: "eligible")
    assert_raises(lifecycle::Refused) { lifecycle.transition!(mutation, "active", reason: "job") }
    lifecycle.transition!(mutation, "active", reason: "reviewed", actor_id: 1)
    assert_equal "active", mutation.reload.status
  end

  test "activation retires the previous version; rollback restores it and touches no financial record" do
    lifecycle = BillieCommand::Learning::RuleLifecycle
    v1 = learned_rule(key: "learned_rollback", status: "eligible")
    lifecycle.transition!(v1, "active", reason: "v1")
    v2 = learned_rule(key: "learned_rollback", status: "eligible", version: 2, keywords: ["家产"])
    lifecycle.transition!(v2, "active", reason: "v2")
    assert_equal "retired", v1.reload.status
    before = Finance::Transaction.count
    restored = lifecycle.rollback!(v2, reason: "bad matches", actor_id: 7)
    assert_equal v1.id, restored.id
    assert_equal "active", v1.reload.status
    assert_equal "disabled", v2.reload.status
    assert v2.events.where(action: "rolled_back", actor_id: 7).exists?
    assert_equal before, Finance::Transaction.count
    assert_includes BillieCommand::Learning::RuleRegistry.active.map(&:id), v1.id, "the registry sees the rollback without a redeploy"
  end

  test "the learning job is bounded, idempotent, keeps weak candidates out of shadow and disables unhealthy rules" do
    BillieCommand::Learning::SampleCollector.seed_synthetic!
    first = BillieCommand::LearningJob.perform_now(limit: 5)
    assert first[:seed_rules_created] > 10
    second = BillieCommand::LearningJob.perform_now(limit: 5)
    assert_equal 0, second[:seed_rules_created]
    assert_equal 0, second[:candidates_created]
    BillieCommand::Rule.where("provenance->>'source' = 'learned'").each do |rule|
      refute_equal "active", rule.status, "no learned rule becomes active from synthetic evidence alone"
    end
    unhealthy = learned_rule(status: "shadow", keywords: ["家什"])
    12.times { BillieCommand::ShadowResult.create!(rule: unhealthy, authoritative_route: "system2", outcome: "differ", differences: [{"field" => "intent", "risk" => true}], created_at: Time.current) }
    assert BillieCommand::LearningJob.perform_now(limit: 5)[:disabled_for_health] >= 1
    assert_equal "disabled", unhealthy.reload.status
  end

  test "evaluated candidates and mutation rules awaiting an administrator leave capacity for other rules" do
    first = learned_rule
    waiting = learned_rule
    mutation = learned_rule(intent: "transaction.create", status: "eligible")
    read = learned_rule(status: "eligible")
    first.events.create!(action: "evaluated", data: {"digest" => first.definition_digest, "corpus" => BillieCommand::Evals::Corpus::CURRENT}, created_at: Time.current)
    BillieCommand::LearningJob.perform_now(limit: 1)
    assert waiting.events.where(action: "evaluated").exists?
    assert_equal 1, first.events.where(action: "evaluated").count
    assert_equal "active", read.reload.status
    assert_equal "eligible", mutation.reload.status
    assert_equal 0, BillieCommand::LearningJob.perform_now(limit: 1)[:kept_candidate]
  end

  test "shadow promotion uses exact evidence and counts each risky comparison once" do
    rule = learned_rule(status: "shadow")
    policy = BillieCommand::Evals::PromotionPolicy
    30.times { rule.shadow_results.create!(authoritative_route: "system2", outcome: "agree", created_at: Time.current) }
    evidence = {"matched" => 100_000, "correct" => 98_999, "precision" => 0.99}
    offline = policy::Decision.new(pass: true, reasons: [], evidence: evidence)
    refute policy.eligible(rule, offline_decision: offline).pass
    evidence["correct"] = 99_000
    assert policy.eligible(rule, offline_decision: offline).pass
    rule.shadow_results.create!(authoritative_route: "system2", outcome: "differ",
      differences: [{"field" => "amount", "risk" => true}, {"field" => "account", "risk" => true}], created_at: Time.current)
    result = policy.eligible(rule, offline_decision: offline)
    refute result.pass
    assert_equal [31, 30, 1], result.evidence.values_at("shadow_compared", "shadow_agreed", "shadow_risk_differences")
  end

  test "promotion needs real shadow evidence; insufficient evidence keeps a rule in shadow" do
    rule = learned_rule(status: "shadow")
    decision = BillieCommand::Evals::PromotionPolicy.eligible(rule)
    refute decision.pass
    assert decision.reasons.any? { |r| r.include?("shadow comparisons") }
  end
end
