require "test_helper"

# Historical book figures must not change silently (owner, 2026-12-02). Assets on the legacy depreciation fields keep
# the original convention ("elapsed_months": whole months since acquisition); the Accounting Details conventions
# (full_month / mid_month) apply only when the person chooses one. Pure Ruby, no database for the formula checks.
class FinanceFixedAssetsDepreciationConventionTest < ActiveSupport::TestCase
  BookValue = Finance::FixedAssets::BookValue

  # The pre-Engine Finance::FixedAssets::Depreciation, verbatim (git show e35f500a^:app/services/finance/fixed_assets/depreciation.rb).
  module Original
    module_function

    def book_value(asset, on:)
      return unless asset.depreciating?
      cost = asset.cost_basis
      life = asset.useful_life_months
      return unless cost && life && asset.acquired_on
      residual = [asset.residual_value.to_d, cost].min
      months = months_between(asset.acquired_on, on)
      return cost if months <= 0
      return residual if months >= life
      case asset.depreciation_method
      when "straight_line"
        cost - (cost - residual) * months / life
      when "declining_balance"
        rate = [2.to_d / life, 1.to_d].min
        [cost * (1 - rate)**months, residual].max
      end.round(2)
    end

    def months_between(from, to)
      return 0 if to < from
      months = (to.year - from.year) * 12 + (to.month - from.month)
      months -= 1 if to.day < from.day && !(to == to.end_of_month && from.day > to.day)
      [months, 0].max
    end
  end

  def legacy(method, acquired_on:, price: BigDecimal("30000"), life: 60, residual: nil, costs: nil)
    Finance::FixedAsset.new(name: "Synthetic", category: "equipment", currency: "USD", purchase_price: price, acquisition_costs: costs,
      acquired_on: acquired_on, depreciation_method: method, useful_life_months: life, residual_value: residual)
  end

  test "legacy straight-line and declining assets keep exactly the original book values on every day" do
    cases = [
      legacy("straight_line", acquired_on: Date.new(2024, 1, 15)),
      legacy("straight_line", acquired_on: Date.new(2023, 1, 31), life: 37, residual: BigDecimal("1234.56"), costs: BigDecimal("999.99")),
      legacy("declining_balance", acquired_on: Date.new(2022, 3, 31), life: 48, residual: BigDecimal("500")),
      legacy("declining_balance", acquired_on: Date.new(2025, 2, 28), price: BigDecimal("2499.99"), life: 36)
    ]
    cases.each do |asset|
      assert_equal "elapsed_months", BookValue.engine(asset).policy.convention
      day = asset.acquired_on - 40
      while day <= asset.acquired_on + (asset.useful_life_months * 31) + 60
        expected = Original.book_value(asset, on: day)
        assert_equal expected, BookValue.book_value(asset, on: day), "#{asset.depreciation_method} acquired #{asset.acquired_on} on #{day}"
        day += 9
      end
    end
  end

  test "a mid-month acquisition keeps the original whole-month figure" do
    asset = legacy("straight_line", acquired_on: Date.new(2025, 12, 15), price: BigDecimal("30000"), life: 60)
    on = Date.new(2026, 12, 2)
    assert_equal Original.book_value(asset, on: on), BookValue.book_value(asset, on: on)
    assert_equal BigDecimal("24500.00"), BookValue.book_value(asset, on: on), "11 whole months elapsed"
  end

  test "period charges count every anniversary inside the period once, and add up across consecutive periods" do
    asset = legacy("straight_line", acquired_on: Date.new(2025, 1, 1), price: BigDecimal("12000"), life: 24)
    months = (1..12).map do |m|
      first = Date.new(2025, m, 1)
      BookValue.charge(asset, from: first, to: first.end_of_month)
    end
    # Acquired Jan 1: the first whole month ends on the Feb 1 anniversary, so January charges nothing.
    assert_equal [BigDecimal(0)] + [BigDecimal("500")] * 11, months
    year = BookValue.charge(asset, from: Date.new(2025, 1, 1), to: Date.new(2025, 12, 31))
    assert_equal months.sum, year
    assert_equal BookValue.book_value(asset, on: Date.new(2024, 12, 31)) - BookValue.book_value(asset, on: Date.new(2025, 12, 31)), year
  end

  test "the Reports schedule row is consistent: opening - depreciation = closing" do
    travel_to Time.zone.local(2026, 12, 2, 12) do
      user = create(:onboarded_user, usage_region: "US")
      Finance::FixedAsset.create!(user: user, name: "Synthetic press", category: "equipment", currency: "USD", purchase_price: 30_000,
        acquired_on: Date.new(2024, 1, 15), depreciation_method: "straight_line", useful_life_months: 60)
      row = Finance::FixedAssets::Portfolio.for(user).depreciation_schedule(from: Date.new(2026, 1, 1), to: Date.new(2026, 11, 30)).first
      assert_equal "elapsed_months", row[:convention]
      assert_equal row[:opening_book_value] - row[:depreciation], row[:closing_book_value]
      assert_equal BigDecimal("5500"), row[:depreciation], "11 anniversaries (Jan 15 … Nov 15) at 500"
    end
  end

  test "choosing a convention in Accounting Details is the explicit opt-in to Engine figures" do
    asset = legacy("straight_line", acquired_on: Date.new(2024, 1, 15))
    asset.accounting = {"convention" => "full_month"}
    engine = BookValue.engine(asset)
    assert_equal "full_month", engine.policy.convention
    refute_equal Original.book_value(asset, on: Date.new(2026, 12, 2)), BookValue.book_value(asset, on: Date.new(2026, 12, 2))
  end

  test "an Accounting Details method keeps the Engine default convention" do
    asset = legacy("none", acquired_on: Date.new(2024, 1, 15))
    asset.accounting = {"method" => "straight_line", "residual_value" => "0", "useful_life_months" => 60}
    assert_equal "full_month", BookValue.engine(asset).policy.convention
  end

  test "elapsed_months is refused for methods it does not define (never guessed)" do
    engine = Finance::FixedAssets::Accounting::Engine.new({"method" => "units_of_production", "convention" => "elapsed_months", "capitalized_cost" => "100",
      "residual_value" => "0", "total_units" => "10", "in_service_date" => "2025-01-01"})
    assert_equal :unsupported, engine.status
  end

  test "the schedule rows of the original convention sum to the accumulated depreciation" do
    asset = legacy("declining_balance", acquired_on: Date.new(2022, 3, 31), life: 48, residual: BigDecimal("500"))
    engine = BookValue.engine(asset)
    on = Date.new(2026, 12, 2)
    rows = engine.schedule(through: on)
    assert_equal BookValue.accumulated(asset, on: on, engine: engine), rows.sum(BigDecimal(0)) { |r| r[:depreciation] }
    assert_equal BigDecimal("500"), BookValue.book_value(asset, on: on), "life passed: exactly residual"
  end
end
