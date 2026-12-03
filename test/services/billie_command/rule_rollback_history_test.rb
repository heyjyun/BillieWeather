require "test_helper"
require_relative "../../support/billie_method_stub"

class BillieCommandRuleRollbackHistoryTest < ActiveSupport::TestCase
  include BillieMethodStub

  teardown { BillieCommand::Learning::RuleRegistry.invalidate! }

  test "a later rollback skips a previously rejected version in the live registry" do
    key = "learned_history_#{SecureRandom.hex(4)}"
    first, rejected, latest = %w[portfolio holdings assets].each_with_index.map do |keyword, index|
      build_eligible(key, index + 1, keyword)
    end
    lifecycle = BillieCommand::Learning::RuleLifecycle
    lifecycle.transition!(first, "active", reason: "initial accepted version")
    lifecycle.transition!(rejected, "active", reason: "approved second version")
    assert_equal first.id, lifecycle.rollback!(rejected, reason: "incorrect matches").id
    assert_equal "disabled", rejected.reload.status

    lifecycle.transition!(latest, "active", reason: "approved third version")
    assert_equal latest.id, active_rule(key).id
    restored = lifecycle.rollback!(latest, reason: "regression in third version")

    assert_equal first.id, restored&.id
    assert_equal first.id, active_rule(key).id
    assert_equal ["active", "disabled", "disabled"], [first, rejected, latest].map { |rule| rule.reload.status }
    assert_equal "rolled_back", rejected.events.order(:id).last.action
  end

  test "seed fallback initializes a pristine registry but cannot undo explicit deactivation of every seed" do
    registry = BillieCommand::Learning::RuleRegistry
    assert_empty BillieCommand::Rule.all
    registry.invalidate!
    expected_keys = registry.seed_definitions.pluck("rule_key").sort
    assert_predicate expected_keys, :present?
    assert_equal expected_keys, registry.active.map { |rule| rule.definition.fetch("rule_key") }.sort

    assert_equal expected_keys.size, registry.sync_seed!
    assert_equal expected_keys.size, registry.active.size
    BillieCommand::Rule.active.each do |rule|
      BillieCommand::Learning::RuleLifecycle.transition!(rule, "disabled", reason: "withdraw seed")
    end

    assert_equal expected_keys.size, BillieCommand::Rule.where(status: "disabled").count
    assert_empty registry.active
    registry.invalidate!
    assert_empty registry.active
    assert_empty registry.shadow
  end

  test "a registry outage suppresses rules until the next successful refresh without reviving a withdrawn seed" do
    registry = BillieCommand::Learning::RuleRegistry
    registry.sync_seed!
    withdrawn = BillieCommand::Rule.active.order(:id).first!
    BillieCommand::Learning::RuleLifecycle.transition!(withdrawn, "disabled", reason: "emergency withdrawal")
    approved = registry.active.map(&:id).sort
    assert_predicate approved, :present?
    refute_includes approved, withdrawn.id

    expire_cache(registry)
    stub_method(BillieCommand::Rule, :pick, ->(*) { raise ActiveRecord::StatementInvalid, "synthetic registry outage" }) do
      assert_empty registry.active
      assert_empty registry.shadow
    end
    expire_cache(registry)
    assert_equal approved, registry.active.map(&:id).sort
  end

  test "rollback leaves a manually retired rule out of the registry" do
    key = "learned_history_#{SecureRandom.hex(4)}"
    first = build_eligible(key, 1, "portfolio")
    second = build_eligible(key, 2, "assets")
    lifecycle = BillieCommand::Learning::RuleLifecycle
    lifecycle.transition!(first, "active", reason: "initial acceptance")
    lifecycle.transition!(first, "retired", reason: "manual withdrawal")
    lifecycle.transition!(second, "active", reason: "replacement approved")
    assert_nil lifecycle.rollback!(second, reason: "replacement withdrawn")
    assert_equal "retired", first.reload.status
    assert_empty BillieCommand::Learning::RuleRegistry.active.select { |rule| rule.definition.fetch("rule_key") == key }
  end

  private

  # Advance only the cache deadline. Keeping its revision reproduces a real
  # periodic refresh against an unchanged table after connectivity returns.
  def expire_cache(registry)
    registry.instance_variable_set(:@checked_at, registry.monotonic - registry::REFRESH - 1)
  end

  def active_rule(key)
    BillieCommand::Learning::RuleRegistry.active.select { |rule| rule.definition.fetch("rule_key") == key }.sole
  end

  def build_eligible(key, version, keyword)
    template = BillieCommand::Learning::RuleRegistry.seed_definitions.find { |rule| rule["intent"] == "net_worth.query" }
    definition = BillieCommand::SystemOne::RuleDefinition.validate!(template.merge("rule_key" => key, "any_keywords" => [keyword]))
    BillieCommand::Rule.create!(rule_key: key, version: version, intent: "net_worth.query", locales: definition.fetch("locales"),
      status: "eligible", risk_class: "read", definition: definition, definition_digest: BillieCommand::SystemOne::RuleDefinition.digest(definition),
      provenance: {"source" => "learned"})
  end
end
