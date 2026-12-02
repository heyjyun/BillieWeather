require "test_helper"

# Deterministic fixed-asset accounting engine. Pure Ruby, no records. Every expected figure is worked out by hand
# in the comment next to it.
class Finance::FixedAssets::Accounting::EngineTest < ActiveSupport::TestCase
  Accounting = Finance::FixedAssets::Accounting

  def d(value) = BigDecimal(value.to_s)

  def engine(**attrs) = Accounting::Engine.new(Accounting::Policy.from_hash(attrs))

  SL = {
    capitalized_cost: "12000", residual_value: "2000", useful_life_months: 60,
    in_service_date: "2025-01-10", method: "straight_line"
  }.freeze

  test "straight-line: 166.67 a month and the last month absorbs the rounding" do
    e = engine(**SL)
    assert_equal :ok, e.status
    rows = e.schedule(through: Date.new(2035, 1, 1))
    # (12,000 − 2,000) / 60 = 166.666… → 166.67, from 2025-01 (full-month convention) for 60 months.
    assert_equal 60, rows.size
    assert_equal "2025-01", rows.first[:period]
    assert_equal "2029-12", rows.last[:period]
    assert_equal d("12000"), rows.first[:opening_nbv]
    assert_equal d("166.67"), rows.first[:depreciation]
    assert_equal d("11833.33"), rows.first[:closing_nbv]
    assert rows[0..58].all? { |r| r[:depreciation] == d("166.67") }
    # 59 × 166.67 = 9,833.53; last = 10,000 − 9,833.53 = 166.47, closing exactly the 2,000 residual.
    assert_equal d("166.47"), rows.last[:depreciation]
    assert_equal d("2000"), rows.last[:closing_nbv]
    assert_equal d("10000"), rows.last[:accumulated]
    assert_equal d("2000"), e.carrying_amount(on: Date.new(2031, 6, 1))
  end

  test "summary: accumulated, NBV, current period, year to date, remaining life, informational business share" do
    s = engine(**SL, business_use_percent: "60").summary(on: Date.new(2025, 3, 20))
    # Jan–Mar 2025: 3 × 166.67 = 500.01; NBV 12,000 − 500.01 = 11,499.99; 60 − 3 = 57 months left.
    assert_equal :ok, s[:status]
    assert_equal d("500.01"), s[:accumulated_depreciation]
    assert_equal d("11499.99"), s[:net_book_value]
    assert_equal d("166.67"), s[:current_period_depreciation]
    assert_equal d("500.01"), s[:year_to_date_depreciation]
    assert_equal 57, s[:remaining_life_months]
    assert_equal "straight_line", s[:method]
    # Business use never changes book depreciation; 60% of 166.67 = 100.002 → 100.00, of 500.01 = 300.006 → 300.01.
    share = s[:business_portion_of_depreciation]
    assert share[:informational]
    assert_equal d("100.00"), share[:current_period]
    assert_equal d("300.01"), share[:year_to_date]
    # Year to date restarts in January: on 2026-02 → 2 × 166.67 = 333.34.
    assert_equal d("333.34"), engine(**SL).summary(on: Date.new(2026, 2, 1))[:year_to_date_depreciation]
    # Before in service: nothing charged yet.
    before = engine(**SL).summary(on: Date.new(2024, 12, 31))
    assert_equal d("0"), before[:accumulated_depreciation]
    assert_equal d("12000"), before[:net_book_value]
  end

  test "mid-month convention: half a month first and last" do
    rows = engine(capitalized_cost: 1200, residual_value: 0, useful_life_months: 12, in_service_date: "2025-01-20",
      method: "straight_line", convention: "mid_month").schedule(through: Date.new(2026, 12, 1))
    # 1,200 / 12 = 100 a month; weights 0.5, 1 × 11, 0.5 → 13 periods: 50, 100 × 11, 50.
    assert_equal 13, rows.size
    assert_equal d("50"), rows.first[:depreciation]
    assert rows[1..11].all? { |r| r[:depreciation] == d("100") }
    assert_equal d("50"), rows.last[:depreciation]
    assert_equal d("0"), rows.last[:closing_nbv]
  end

  test "unsupported convention" do
    assert_equal :unsupported, engine(**SL, convention: "half_year").status
  end

  test "double-declining switches to straight-line when SL over the remaining life is at least the DDB charge" do
    rows = engine(capitalized_cost: 1200, residual_value: 0, useful_life_months: 12, in_service_date: "2025-01-01",
      method: "double_declining").schedule(through: Date.new(2026, 1, 1))
    # Monthly rate 2 / 12. DDB vs SL (NBV / months left):
    #  1: 1,200 / 6 = 200.00 vs 100.00           → 200.00, NBV 1,000.00
    #  2: 166.67 vs 90.91                        → 166.67, NBV 833.33
    #  3: 138.89 vs 83.33                        → 138.89, NBV 694.44
    #  4: 115.74 vs 77.16                        → 115.74, NBV 578.70
    #  5: 96.45 vs 72.34                         → 96.45,  NBV 482.25
    #  6: 80.375 → 80.38 vs 68.89                → 80.38,  NBV 401.87
    #  7: 66.978 → 66.98 vs 401.87 / 6 = 66.98   → switch, 66.98, NBV 334.89
    #  8–11: 334.89/5, 267.91/4, 200.93/3, 133.95/2 each round to 66.98
    #  12: last absorbs 1,200 − 1,133.03 = 66.97
    expected = %w[200.00 166.67 138.89 115.74 96.45 80.38 66.98 66.98 66.98 66.98 66.98 66.97].map { d(it) }
    assert_equal expected, rows.map { it[:depreciation] }
    assert_equal d("0"), rows.last[:closing_nbv]
  end

  test "declining balance at an explicit 30% a year, floored at residual, final period writes down" do
    e = engine(capitalized_cost: 10_000, residual_value: 1000, useful_life_months: 60, in_service_date: "2025-01-10",
      method: "declining_balance", declining_rate_percent: "30")
    rows = e.schedule(through: Date.new(2030, 12, 1))
    # 30% / 12 = 2.5% a month: 250.00 (NBV 9,750), 243.75 (NBV 9,506.25), 237.65625 → 237.66 (NBV 9,268.59).
    assert_equal [d("250"), d("243.75"), d("237.66")], rows.first(3).map { it[:depreciation] }
    assert_equal d("9268.59"), rows[2][:closing_nbv]
    assert_equal 60, rows.size
    # The last month of the life writes the remaining NBV down to the 1,000 residual (no switch).
    assert_equal d("1000"), rows.last[:closing_nbv]
    assert_equal rows[-2][:closing_nbv] - d("1000"), rows.last[:depreciation]
  end

  test "declining balance never goes below residual" do
    rows = engine(capitalized_cost: 1000, residual_value: 990, useful_life_months: 12, in_service_date: "2025-01-01",
      method: "declining_balance", declining_rate_percent: 30).schedule(through: Date.new(2025, 12, 1))
    # 2.5% of 1,000 = 25, capped at 1,000 − 990 = 10; afterwards 0 until the life ends.
    assert_equal d("10"), rows.first[:depreciation]
    assert rows.drop(1).all? { it[:depreciation].zero? && it[:closing_nbv] == d("990") }
    assert_equal 12, rows.size
  end

  test "declining balance requires an explicit rate" do
    e = engine(capitalized_cost: 1000, residual_value: 0, useful_life_months: 12, in_service_date: "2025-01-01",
      method: "declining_balance")
    assert_equal :incomplete, e.status
    assert_equal [:declining_rate_percent], e.missing_fields
    assert_equal [], e.schedule(through: Date.new(2025, 12, 1))
  end

  test "units of production with a missing month flagged and a final write-down" do
    attrs = {capitalized_cost: 10_000, residual_value: 1000, total_units: 100_000, in_service_date: "2025-01-01",
             method: "units_of_production", units_by_period: {"2025-01" => 10_000, "2025-03" => "25000"}}
    e = engine(**attrs)
    rows = e.schedule(through: Date.new(2025, 3, 31))
    # 9,000 × 10,000 / 100,000 = 900.00; February has no units → 0, flagged; 9,000 × 25,000 / 100,000 = 2,250.00.
    assert_equal [d("900"), d("0"), d("2250")], rows.map { it[:depreciation] }
    assert_equal [false, true, false], rows.map { it[:missing_usage] }
    assert_equal ["2025-02"], e.missing_usage_periods(through: Date.new(2025, 3, 31))
    assert_equal d("6850"), rows.last[:closing_nbv]

    # April reaches 105,000 cumulative units ≥ 100,000: the remaining 5,850 is written down; the schedule ends.
    rows = engine(**attrs.merge(units_by_period: attrs[:units_by_period].merge("2025-04" => 70_000)))
      .schedule(through: Date.new(2025, 12, 1))
    assert_equal 4, rows.size
    assert_equal d("5850"), rows.last[:depreciation]
    assert_equal d("1000"), rows.last[:closing_nbv]
  end

  test "land is non-depreciable automatically; other categories are not" do
    land = engine(asset_type: "land", asset_category: "real_estate", capitalized_cost: 500_000,
      in_service_date: "2024-06-01", method: "straight_line")
    assert_equal :non_depreciable, land.status
    rows = land.schedule(through: Date.new(2024, 8, 1))
    assert_equal 3, rows.size
    assert rows.all? { it[:depreciation].zero? && it[:closing_nbv] == d("500000") }
    assert_equal d("500000"), land.carrying_amount(on: Date.new(2030, 1, 1))

    explicit = engine(capitalized_cost: 2000, in_service_date: "2024-01-01", method: "non_depreciable")
    assert_equal :non_depreciable, explicit.status

    # Precious metals are not auto-treated: without a method they are incomplete, never assumed non-depreciable.
    metals = engine(asset_category: "precious_metals", capitalized_cost: 2000, in_service_date: "2024-01-01")
    assert_equal :incomplete, metals.status
    assert_includes metals.missing_fields, :method
  end

  test "opening balances mid-life re-spread the carrying amount over the remaining life" do
    e = engine(**SL, in_service_date: "2023-01-15", opening_accumulated_depreciation: "4000",
      opening_as_of: "2024-12-31")
    rows = e.schedule(through: Date.new(2030, 1, 1))
    # In service 2023-01; 24 months used through 2024-12 → 36 left, from 2025-01.
    # Carrying 12,000 − 4,000 = 8,000; (8,000 − 2,000) / 36 = 166.666… → 166.67;
    # last = 6,000 − 35 × 166.67 (5,833.45) = 166.55.
    assert_equal 36, rows.size
    assert_equal "2025-01", rows.first[:period]
    assert_equal d("8000"), rows.first[:opening_nbv]
    assert_equal d("4166.67"), rows.first[:accumulated]
    assert_equal d("166.55"), rows.last[:depreciation]
    assert_equal d("2000"), rows.last[:closing_nbv]

    s = e.summary(on: Date.new(2025, 6, 15))
    # 4,000 + 6 × 166.67 = 5,000.02; NBV 6,999.98; 60 − 30 = 30 months left.
    assert_equal d("5000.02"), s[:accumulated_depreciation]
    assert_equal d("6999.98"), s[:net_book_value]
    assert_equal d("1000.02"), s[:year_to_date_depreciation]
    assert_equal 30, s[:remaining_life_months]
    # In the opening month itself the opening figures are reported; earlier months are unknown.
    assert_equal d("8000"), e.carrying_amount(on: Date.new(2024, 12, 31))
    assert_nil e.carrying_amount(on: Date.new(2024, 6, 1))
  end

  test "opening figures need both the amount and the date" do
    e = engine(**SL, opening_accumulated_depreciation: "4000")
    assert_equal :incomplete, e.status
    assert_equal [:opening_as_of], e.missing_fields
  end

  test "not_specified is not configured and has no schedule" do
    e = engine(**SL, method: "not_specified")
    assert_equal :not_configured, e.status
    assert_equal [], e.schedule(through: Date.new(2026, 1, 1))
    assert_nil e.summary(on: Date.new(2026, 1, 1))[:net_book_value]
  end

  test "missing inputs are listed and never defaulted" do
    e = engine(capitalized_cost: 5000, method: "straight_line")
    assert_equal :incomplete, e.status
    assert_equal %i[in_service_date residual_value useful_life_months], e.missing_fields
    assert_nil e.carrying_amount(on: Date.new(2026, 1, 1))
    assert_equal %i[capitalized_cost in_service_date method], engine.missing_fields
  end

  test "residual above cost is invalid" do
    e = engine(**SL, residual_value: "12000.01")
    assert_equal :invalid, e.status
    assert_includes e.errors, "residual value exceeds capitalized cost"
    assert_equal [], e.schedule(through: Date.new(2026, 1, 1))
  end

  test "unparseable input is invalid, not missing" do
    e = engine(**SL, capitalized_cost: "twelve thousand")
    assert_equal :invalid, e.status
    assert_empty e.missing_fields
  end
end
