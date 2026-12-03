require "test_helper"

# Finance::BudgetMethods: the per-method engine (spec §6.1-6.8). The first test runs every shared parity
# case in packages/finance-core/test/fixtures/budget-methods.json — the same cases the TypeScript suite
# (packages/finance-core/test/budgetMethodsParity.test.ts) runs — so the two platforms cannot drift.
class Finance::BudgetMethodsTest < ActiveSupport::TestCase
  M = Finance::BudgetMethods
  FIXTURES = JSON.parse(Rails.root.join("packages/finance-core/test/fixtures/budget-methods.json").read).fetch("cases")
  DATE_KEYS = %w[asOf targetDate on].freeze

  def snake(key) = key.to_s.gsub(/([A-Z])/) { "_#{$1.downcase}" }

  def to_ruby(value, key = nil)
    case value
    when Array then value.map { |item| to_ruby(item) }
    when Hash
      if key == "planned"
        return value.to_h { |field, amount| [field.to_sym, amount.nil? ? nil : BigDecimal(amount) / 100] }
      end
      value.to_h do |name, item|
        if name.end_with?("Minor")
          [snake(name.delete_suffix("Minor")).to_sym, item.nil? ? nil : BigDecimal(item) / 100]
        elsif DATE_KEYS.include?(name) && item.is_a?(String)
          [snake(name).to_sym, Date.iso8601(item)]
        else
          [snake(name).to_sym, to_ruby(item, name)]
        end
      end
    else value
    end
  end

  def lookup(actual, key)
    return actual[key.to_sym] if actual.key?(key.to_sym)
    actual[key.to_s]
  end

  def assert_subset(expected, actual, path, money: false)
    case expected
    when Array
      assert_kind_of Array, actual, path
      assert_equal expected.size, actual.size, "#{path}.length"
      expected.each_with_index { |item, index| assert_subset(item, actual[index], "#{path}[#{index}]") }
    when Hash
      assert_kind_of Hash, actual, path
      expected.each do |key, value|
        if key.end_with?("Minor")
          name = snake(key.delete_suffix("Minor"))
          assert actual.key?(name.to_sym), "#{path}.#{name} exists"
          inner = actual[name.to_sym]
          if value.is_a?(Hash)
            value.each { |k, v| assert_equal v, M.cents(lookup(inner, k)), "#{path}.#{name}.#{k}" }
          else
            assert_subset(value, inner, "#{path}.#{name}", money: true)
          end
        else
          name = snake(key)
          assert actual.key?(name.to_sym), "#{path}.#{name} exists"
          assert_subset(value, actual[name.to_sym], "#{path}.#{name}")
        end
      end
    else
      actual = M.cents(actual) if money && !actual.nil?
      actual = actual.iso8601 if actual.is_a?(Date)
      if expected.nil?
        assert_nil actual, path
      else
        assert_equal expected, actual, path
      end
    end
  end

  test "every shared parity case gives the TypeScript result" do
    FIXTURES.each do |fixture|
      result = M.public_send(snake(fixture.fetch("fn")), *to_ruby(fixture.fetch("args")))
      assert_subset(fixture.fetch("expected"), result, fixture.fetch("name"))
    end
    assert_operator FIXTURES.size, :>=, 30
  end

  test "percentage splits always add back to the base" do
    (0...5000).step(37).each do |base_cents|
      [[3333, 3333, 3333], [5000, 3000, 2000], [1, 1, 9997], [1250, 1250, 2500, 125]].each do |shares|
        plan = M.percentage_plan_exact(basis: BigDecimal(base_cents) / 100, basis_source: "amount",
          lines: shares.each_with_index.map { |bp, index| {label: "L#{index}", basis_points: bp} })
        planned = plan[:lines].sum { |line| line[:planned] }
        assert_equal BigDecimal(base_cents) / 100, planned + plan[:unallocated]
      end
    end
  end

  test "rounding is half away from zero for negative values too" do
    assert_equal 3, M.mul_div_round(5, 1, 2)
    assert_equal(-3, M.mul_div_round(-5, 1, 2))
    assert_equal 1_002_739_726_027_396, M.mul_div_round(999_999_999_999_999, 366, 365)
  end

  test "envelope helpers and per-method validation" do
    a = {label: "A", allocated: 100.to_d, rollover: 0.to_d, spent: 20.to_d}
    b = {label: "B", allocated: 50.to_d, rollover: -5.to_d, spent: 70.to_d}
    assert_equal 25.to_d, M.cover_overspend_amount(a, b)
    assert_equal 0.to_d, M.next_envelope_rollover(b, false)
    assert_equal(-25.to_d, M.next_envelope_rollover(b, true))
    assert_equal %w[same_envelope], [M.move_envelope_funds([a, b], from_label: "A", to_label: "A", amount: 1.to_d)[:code]]
    assert_equal %w[not_balanced], M.zero_based_activation_issues(100.to_d, [{label: "X", kind: "savings", planned: 99.to_d}]).map { |i| i[:code] }
    assert_empty M.zero_based_activation_issues(100.to_d, [{label: "X", kind: "savings", planned: 100.to_d}])
    assert_equal %w[invalid_target invalid_date invalid_frequency invalid_contribution invalid_amount],
      M.validate_goal(target: 0.to_d, target_date: "2027-02-30", frequency: "daily", planned_contribution: 0.to_d, baseline: -1.to_d).map { |i| i[:code] }
    assert_equal %w[duplicate_component unknown_component too_few_components], M.validate_hybrid_components(%w[goal goal magic]).map { |i| i[:code] }
    assert_equal 1, M.months_ceil(Date.new(2027, 1, 31), Date.new(2027, 2, 28))
  end
end
