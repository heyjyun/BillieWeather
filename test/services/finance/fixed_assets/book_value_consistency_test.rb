require "test_helper"

# One depreciation engine everywhere: the same asset on the same day has the same book figures in Metrics (asset page
# and Portfolio), the Fixed Asset Register, the Reports section (Portfolio#depreciation_schedule / non_cash_changes)
# and the disposal summary. Every expected value is worked out by hand next to it. Synthetic data only.
class Finance::FixedAssets::BookValueConsistencyTest < ActiveSupport::TestCase
  TODAY = Date.new(2026, 11, 15)
  YEAR = Date.new(2026, 1, 1)
  FA = Finance::FixedAssets

  class SameCurrency
    def convert(amount, from, to) = (from == to) ? amount.to_d : nil
  end

  # 12,000 cost, 2,000 residual, 60 months straight-line from 2025-01: 10,000 / 60 = 166.666… → 166.67 a month.
  POLICY = {method: "straight_line", capitalized_cost: "12000", in_service_date: "2025-01-01", useful_life_months: 60,
            residual_value: "2000", classification: "ppe"}.freeze

  setup do
    @user = create(:onboarded_user, usage_region: "US")
    Finance::Profile.find_or_create_by!(user_id: @user.id) { |profile| profile.currency = "USD" }
  end

  def asset(**attributes)
    defaults = {user: @user, name: "Synthetic machine", category: "equipment", currency: "USD", purchase_price: 12_000, acquired_on: Date.new(2025, 1, 1)}
    Finance::FixedAsset.create!(defaults.merge(attributes))
  end

  def portfolio = FA::Portfolio.new(user: @user, today: TODAY, currency: "USD", converter: SameCurrency.new)

  def loaded(record) = portfolio.assets.find { |a| a.id == record.id }

  def figures(record)
    p = portfolio
    a = p.assets.find { |x| x.id == record.id }
    {
      metrics: p.metrics_for(a)[:book_value],
      register: FA::Accounting::Register.row(a, on: TODAY)[:net_book_value],
      report: p.depreciation_schedule(from: YEAR, to: TODAY).find { |row| row[:asset].id == a.id }[:closing_book_value],
      book_value: FA::BookValue.book_value(a, on: TODAY),
      shim: FA::Depreciation.book_value(a, on: TODAY)
    }
  end

  test "portfolio, register, report and metrics give the same book value for the same asset and day" do
    a = asset(accounting: POLICY)
    # 2025-01 … 2026-11 = 23 months × 166.67 = 3,833.41 → NBV 12,000 − 3,833.41 = 8,166.59.
    expected = "8166.59".to_d
    assert_equal({metrics: expected, register: expected, report: expected, book_value: expected, shim: expected}, figures(a))

    row = portfolio.depreciation_schedule(from: YEAR, to: TODAY).sole
    # Start of period = end of 2025-12: 12 × 166.67 = 2,000.04 → 9,999.96. In 2026-01 … 2026-11: 11 × 166.67 = 1,833.37.
    assert_equal ["9999.96".to_d, "1833.37".to_d, :ok, "straight_line"], row.values_at(:opening_book_value, :depreciation, :status, :method)
    assert_equal row[:opening_book_value] - row[:depreciation], row[:closing_book_value]
    assert_equal "1833.37".to_d, portfolio.non_cash_changes(from: YEAR, to: TODAY)[:depreciation]
    assert_equal "1833.37".to_d, FA::Depreciation.charge(loaded(a), from: YEAR, to: TODAY)
    # Asset page Accounting section reads the same engine summary.
    assert_equal expected, FA::BookValue.summary(loaded(a), on: TODAY)[:net_book_value]
  end

  test "the person's share scales metrics and the report; the register stays at 100% of the asset" do
    a = asset(accounting: POLICY, ownership_percent: 50)
    f = figures(a)
    assert_equal "8166.59".to_d, f[:register]
    assert_equal "4083.30".to_d, f[:metrics]                 # 8,166.59 × 50% = 4,083.295 → 4,083.30
    assert_equal "4083.30".to_d, f[:report]
    assert_equal "916.69".to_d, portfolio.non_cash_changes(from: YEAR, to: TODAY)[:depreciation] # 1,833.37 × 50%
  end

  test "a revaluation changes market value only, never the book value" do
    a = asset(accounting: POLICY)
    a.valuations.create!(user: @user, amount: 5_000, valued_on: Date.new(2026, 3, 1))
    a.valuations.create!(user: @user, amount: 15_000, valued_on: Date.new(2026, 10, 1))
    p = portfolio
    m = p.metrics_for(loaded(a))
    assert_equal 15_000, m[:current_value]
    assert_equal "estimated", m[:value_basis]
    assert_equal "8166.59".to_d, m[:book_value], "valuations never change the book value"
    # The year starts before any valuation, so there is no starting value and no revaluation is reported.
    assert_equal 0, p.non_cash_changes(from: YEAR, to: TODAY)[:revaluation]
    # From 2026-06-01: start 5,000 (2026-03-01), end 15,000 (2026-10-01) → +10,000. Book figures are untouched.
    changes = p.non_cash_changes(from: Date.new(2026, 6, 1), to: TODAY)
    assert_equal 10_000, changes[:revaluation]
    assert_equal "1000.02".to_d, changes[:depreciation]      # 2026-06 … 2026-11 = 6 × 166.67
  end

  test "land is never depreciated; without any accounting policy it is not specified, not 0" do
    land = asset(name: "Synthetic lot", category: "real_estate", asset_type: "land", purchase_price: 500_000, acquired_on: Date.new(2024, 6, 1),
      accounting: {method: "straight_line", capitalized_cost: "500000", in_service_date: "2024-06-01", useful_life_months: 600, residual_value: "0"})
    bare_land = asset(name: "Synthetic lot 2", category: "real_estate", asset_type: "land", purchase_price: 80_000, acquired_on: Date.new(2024, 6, 1))
    f = figures(land)
    assert_equal [500_000] * 5, f.values, "land: book value = cost everywhere"
    row = portfolio.depreciation_schedule(from: YEAR, to: TODAY).find { |r| r[:asset].id == land.id }
    assert_equal [:non_depreciable, "non_depreciable", 0], row.values_at(:status, :method, :depreciation)

    bare = portfolio.depreciation_schedule(from: YEAR, to: TODAY).find { |r| r[:asset].id == bare_land.id }
    assert_equal [:not_configured, false, nil, nil], bare.values_at(:status, :configured, :depreciation, :closing_book_value)
    assert_nil portfolio.metrics_for(loaded(bare_land))[:book_value]
    assert_nil FA::Accounting::Register.row(loaded(bare_land), on: TODAY)[:net_book_value]
    changes = portfolio.non_cash_changes(from: YEAR, to: TODAY)
    assert_equal 0, changes[:depreciation]
    assert_equal 0, changes[:depreciation_unknown], "no policy is not an unknown charge"
  end

  test "unknown method or missing inputs show as not specified / incomplete, never 0" do
    none = asset(name: "Synthetic laptop", depreciation_method: "none")
    partial = asset(name: "Synthetic camera", accounting: {method: "straight_line", capitalized_cost: "1000"}, acquired_on: nil, purchase_price: nil)
    rows = portfolio.depreciation_schedule(from: YEAR, to: TODAY).index_by { |r| r[:asset].id }
    assert_equal [:not_configured, nil, nil], rows[none.id].values_at(:status, :depreciation, :closing_book_value)
    assert_equal [:incomplete, nil, nil], rows[partial.id].values_at(:status, :depreciation, :closing_book_value)
    [none, partial].each do |record|
      m = portfolio.metrics_for(loaded(record))
      assert_nil m[:book_value]
      assert_nil m[:annual_depreciation]
      assert_nil m[:current_value], "no valuation and no book value: unknown"
    end
    changes = portfolio.non_cash_changes(from: YEAR, to: TODAY)
    assert_equal 0, changes[:depreciation]
    assert_equal 1, changes[:depreciation_unknown], "only the incomplete policy is an unknown charge"
  end

  test "legacy depreciation columns use the same engine; a blank legacy residual is 0" do
    a = asset(depreciation_method: "straight_line", useful_life_months: 120, purchase_price: 12_000, acquired_on: Date.new(2020, 1, 1))
    # Legacy fields keep the original convention (whole months elapsed since 2020-01-01): 82 months to TODAY at 100
    # → 12,000 − 8,200 = 3,800, the same figure on every page.
    assert_equal [3_800] * 5, figures(a).values
  end

  test "personal use: book depreciation only with an accounting policy, and a personal-use classification is valid" do
    personal = asset(name: "Synthetic personal car", category: "vehicle", asset_use: "personal")
    assert_nil portfolio.metrics_for(loaded(personal))[:book_value]
    assert_equal :not_configured, FA::BookValue.engine(loaded(personal)).status

    with_policy = asset(name: "Synthetic personal car 2", category: "vehicle", asset_use: "personal",
      accounting: POLICY.merge(classification: "personal_use_asset"))
    assert_equal :ok, FA::BookValue.engine(loaded(with_policy)).status
    assert_equal "8166.59".to_d, figures(with_policy)[:metrics]
  end

  test "disposal: carrying amount, proceeds and book gain/loss agree between the report and the asset page; loans stay" do
    loan = @user.finance_bank_accounts.create!(manual: true, name: "Synthetic loan", account_type: "loan", currency: "USD", opening_balance: -3_000,
      opening_balance_on: TODAY - 30)
    a = asset(accounting: POLICY, disposed_on: Date.new(2026, 6, 20), disposal_price: 9_000, disposal_costs: 500, disposal_method: "sale")
    a.liability_links.create!(user: @user, bank_account: loan)
    row = portfolio.disposals(from: YEAR, to: TODAY).sole
    # Carrying at 2026-06: 18 months × 166.67 = 3,000.06 → 8,999.94. Net 9,000 − 500 = 8,500; loss 8,500 − 8,999.94.
    assert_equal ["sale", 9_000, 500, "8999.94".to_d, 8_500, "-499.94".to_d, true],
      row.values_at(:method, :proceeds, :costs, :carrying_amount, :net_proceeds, :gain_or_loss, :loans_linked)
    assert_not row.key?(:cash_after_debt), "the report never assumes the loan is settled"
    page = FA::BookValue.disposal(loaded(a), share: loaded(a).share, remaining_debt: 3_000)
    assert_equal row.slice(:carrying_amount, :net_proceeds, :gain_or_loss), page.slice(:carrying_amount, :net_proceeds, :gain_or_loss)
    assert_equal 5_500, page[:cash_after_debt]                # only with the remaining debt given explicitly

    # Depreciation stops in the disposal month: book value after disposal = carrying amount, everywhere.
    assert_equal "8999.94".to_d, FA::BookValue.book_value(loaded(a), on: TODAY)
    assert_equal "8999.94".to_d, FA::Accounting::Register.row(loaded(a), on: TODAY)[:net_book_value]
    report = portfolio.depreciation_schedule(from: YEAR, to: TODAY).sole
    assert_equal ["8999.94".to_d, "1000.02".to_d], report.values_at(:closing_book_value, :depreciation) # 2026-01 … 06
    assert_equal 1, loan.reload && a.liability_links.count
  end

  test "disposal at a 50% share halves proceeds, costs and carrying amount; without a policy the gain is unknown" do
    a = asset(accounting: POLICY, ownership_percent: 50, disposed_on: Date.new(2026, 6, 20), disposal_price: 9_000, disposal_costs: 500)
    b = asset(name: "Synthetic bare", disposed_on: Date.new(2026, 7, 1), disposal_price: 100)
    rows = portfolio.disposals(from: YEAR, to: TODAY).index_by { |r| r[:asset].id }
    assert_equal [4_500, 250, "4499.97".to_d, "-249.97".to_d], rows[a.id].values_at(:proceeds, :costs, :carrying_amount, :gain_or_loss)
    assert_equal [100, 0, nil, 100, nil], rows[b.id].values_at(:proceeds, :costs, :carrying_amount, :net_proceeds, :gain_or_loss)
    assert_empty portfolio.disposals(from: Date.new(2026, 8, 1), to: TODAY), "outside the period"
  end
end
