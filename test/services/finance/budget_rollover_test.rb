require "test_helper"

# Shared with packages/finance-core/test/budgetRollover.test.ts (budget-rollover.json, minor units there).
class Finance::BudgetRolloverTest < ActiveSupport::TestCase
  FIXTURE = JSON.parse(File.read(Rails.root.join("packages/finance-core/fixtures/budget-rollover.json")))
  R = Finance::BudgetRollover

  def major(minor) = BigDecimal(minor.to_s) / 100

  test "fixture cases match TypeScript" do
    FIXTURE["cases"].each do |c|
      p = c["period"]
      period = {planned: major(p["plannedMinor"]), carried_in: major(p["carriedInMinor"] || 0), spent: major(p["spentMinor"]),
                lines: Array(p["lines"]).map { |l| {label: l["label"], planned: major(l["plannedMinor"]), carried_in: major(l["carriedInMinor"] || 0), spent: major(l["spentMinor"])} }}
      result = R.compute(period, c["policy"])
      assert_equal major(c["carryMinor"]), result[:carry], c["name"]
      assert_equal major(c["remainderMinor"]), result[:remainder], c["name"]
      if c["lines"]
        assert_equal c["lines"].map { |l| [l["label"], major(l["carryMinor"])] }, result[:lines].map { |l| [l[:label], l[:carry]] }, c["name"]
      end
    end
  end

  test "idempotent: the same closed period always carries the same amount" do
    period = {planned: 500.to_d, carried_in: -50.to_d, spent: 300.to_d}
    policy = {"mode" => "both", "surplus_cap" => "100"}
    assert_equal R.compute(period, policy), R.compute(period, policy)
    assert_equal 100.to_d, R.compute(period, policy)[:carry]
    assert_equal "budget:4:rollover:2026-12-01", R.key(4, Date.new(2026, 12, 1))
    assert_equal 0.to_d, R.available_with_carry(10, -20)
  end

  test "validates policies" do
    assert_equal [], R.problems({mode: "surplus", surplus_cap: "10"})
    assert_equal ["mode_invalid"], R.problems({mode: "sometimes"})
    assert_equal ["cap_invalid"], R.problems({mode: "both", deficit_cap: "-1"})
    assert_equal "none", R.policy(nil)[:mode]
  end
end
