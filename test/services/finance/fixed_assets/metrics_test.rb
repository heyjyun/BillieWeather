require "test_helper"

# Fixed Assets calculations (Finance::FixedAssets::Metrics, BookValue / Depreciation shim, Irr, Portfolio). Every expected value
# is worked out by hand in the comment next to it. Synthetic data only.
class Finance::FixedAssets::MetricsTest < ActiveSupport::TestCase
  TODAY = Date.new(2026, 11, 15)

  # Fixed rates, so conversion is exact and a missing pair is really missing (nil), like Fx::Valuation.
  class FakeConverter
    RATES = {%w[EUR USD] => "1.1".to_d, %w[USD EUR] => 1 / "1.1".to_d}.freeze
    def convert(amount, from, to)
      return amount.to_d if from == to
      rate = RATES[[from, to]]
      rate && (amount.to_d * rate).round(2)
    end
  end

  setup do
    @user = create(:onboarded_user, usage_region: "US")
    Finance::Profile.find_or_create_by!(user_id: @user.id) { |profile| profile.currency = "USD" }
  end

  def asset(**attributes)
    Finance::FixedAsset.create!({user: @user, name: "Synthetic asset", category: "real_estate", currency: "USD"}.merge(attributes))
  end

  def value(asset, amount, on)
    asset.valuations.create!(user: @user, amount: amount, valued_on: on)
  end

  def loan(owed, currency: "USD")
    @user.finance_bank_accounts.create!(manual: true, name: "Synthetic mortgage", account_type: "loan", currency: currency, opening_balance: -owed, opening_balance_on: TODAY - 30)
  end

  def entry(amount, on, currency: "USD")
    account = @user.finance_bank_accounts.find_by(name: "Synthetic checking") ||
      @user.finance_bank_accounts.create!(manual: true, name: "Synthetic checking", account_type: "checking", currency: currency, opening_balance: 0, opening_balance_on: Date.new(2015, 1, 1))
    @user.finance_transactions.create!(bank_account: account, booked_on: on, description: "Synthetic #{amount}", original_description: "Synthetic #{amount}",
      amount: amount, kind: amount.negative? ? "expense" : "income", entry_origin: "manual")
  end

  def metrics(asset)
    asset = Finance::FixedAsset.includes(:valuations, :cash_flows, liability_links: :bank_account, transaction_links: :entry).find(asset.id)
    Finance::FixedAssets::Metrics.new(asset: asset, today: TODAY, converter: FakeConverter.new, balances: Finance::BankAccount.balances_for(@user)).to_h
  end

  test "unknown stays unknown: no valuation, no price, no loans means nil figures and named reasons, never 0" do
    m = metrics(asset)
    assert_nil m[:current_value]
    assert_nil m[:cost_basis]
    assert_nil m[:equity]
    assert_nil m[:unrealized_change]
    assert_nil m[:total_roi]
    assert_nil m[:liabilities], "financing not specified (Add later) is unknown, never zero debt"
    assert_includes m[:missing], :financing
    assert_includes m[:missing], :valuation
    assert_includes m[:missing], :purchase_price
    assert_equal 0, metrics(asset(name: "Synthetic owned", financing_status: "fully_owned"))[:liabilities], "Fully owned is a confirmed zero"
  end

  test "value, cost, gain and equity follow the ownership share; the loan does not" do
    a = asset(purchase_price: 400_000, acquisition_costs: 10_000, ownership_percent: 50, acquired_on: Date.new(2020, 6, 1))
    value(a, 500_000, TODAY - 10)
    a.liability_links.create!(user: @user, bank_account: loan(150_000), original_principal: 200_000)
    m = metrics(a)
    assert_equal "250000.0".to_d, m[:current_value]           # 500,000 × 50%
    assert_equal "205000.0".to_d, m[:cost_basis]              # (400,000 + 10,000) × 50%
    assert_equal "45000.0".to_d, m[:unrealized_change]        # 250,000 − 205,000
    assert_in_delta 0.219512, m[:unrealized_change_percent], 1e-6   # 45,000 / 205,000
    assert_equal "150000.0".to_d, m[:liabilities]             # the loan account's own balance
    assert_equal "100000.0".to_d, m[:equity]                  # 250,000 − 150,000
    assert_equal "0.25".to_d, m[:loans].first[:repaid_percent] # (200,000 − 150,000) / 200,000
    assert_equal "estimated", m[:value_basis], "a manual valuation is an estimate, not a verified market value"
  end

  test "a valuation in the future of the report day is ignored; the newest one on or before it wins" do
    a = asset(purchase_price: 100)
    value(a, 120, TODAY - 400)
    value(a, 150, TODAY - 5)
    assert_equal 150, metrics(a)[:current_value]
  end

  test "straight-line depreciation on the legacy fields keeps the original convention (whole months elapsed); book value is never the market value" do
    a = asset(category: "vehicle", purchase_price: 36_000, residual_value: 6_000, depreciation_method: "straight_line", useful_life_months: 60, acquired_on: Date.new(2024, 11, 15))
    # Original convention (docs/architecture/fixed-assets.md § Depreciation conventions): 24 whole months from
    # 2024-11-15 to TODAY (2026-11-15) at 500 (30,000 / 60): 36,000 − 12,000 = 24,000 (not the Engine's 23,500).
    assert_equal 24_000, Finance::FixedAssets::Depreciation.book_value(a, on: TODAY)
    assert_equal 12_000, Finance::FixedAssets::Depreciation.accumulated(a, on: TODAY)
    assert_equal 6_000, Finance::FixedAssets::Depreciation.book_value(a, on: Date.new(2031, 1, 1))
    assert_equal 36_000, Finance::FixedAssets::Depreciation.book_value(a, on: Date.new(2024, 12, 10)), "no whole month elapsed yet"
    m = metrics(a)
    assert_equal 24_000, m[:book_value]
    assert_nil m[:current_value], "no valuation: the market value is unknown, never the book value"
    assert_nil m[:value_basis]
    assert_equal 6_000, m[:annual_depreciation]               # 12 anniversaries (2026-12-15 … 2027-11-15) × 500
  end

  test "double-declining depreciation never goes below the residual value" do
    a = asset(category: "equipment", purchase_price: 10_000, residual_value: 1_000, depreciation_method: "declining_balance", useful_life_months: 48, acquired_on: Date.new(2025, 11, 15))
    # Legacy "declining_balance" is double-declining, original convention: 12 whole months (2025-11-15 → 2026-11-15)
    # at 2/48: 10,000 × (23/24)^12 = 6,000.65, rounded once.
    assert_equal (BigDecimal(10_000) * (1 - BigDecimal(2) / 48)**12).round(2), Finance::FixedAssets::Depreciation.book_value(a, on: TODAY)
    assert_in_delta 6000.65, Finance::FixedAssets::Depreciation.book_value(a, on: TODAY).to_f, 0.02
    assert_equal 1_000, Finance::FixedAssets::Depreciation.book_value(a, on: Date.new(2029, 11, 15))
  end

  test "XIRR of a simple investment" do
    # −100 on day 0, +110 one year later: 10%.
    assert_in_delta 0.10, Finance::FixedAssets::Irr.xirr([[Date.new(2025, 1, 1), -100], [Date.new(2026, 1, 1), 110]]), 1e-4
    assert_nil Finance::FixedAssets::Irr.xirr([[Date.new(2025, 1, 1), 100], [Date.new(2026, 1, 1), 110]]), "no sign change, no rate"
    assert_nil Finance::FixedAssets::Irr.xirr([[Date.new(2025, 1, 1), -100]])
  end

  test "income metrics use estimates only without actual transactions, and never add both" do
    a = asset(usage: "income_producing", purchase_price: 300_000, acquired_on: Date.new(2021, 1, 1))
    value(a, 400_000, TODAY - 30)
    a.cash_flows.create!(user: @user, kind: "rental_income", amount: 2_000, frequency: "monthly")
    a.cash_flows.create!(user: @user, kind: "insurance", amount: 1_200, frequency: "annually")
    a.cash_flows.create!(user: @user, kind: "property_tax", amount: 900, frequency: "quarterly")
    m = metrics(a)
    assert_equal "estimated", m[:noi_basis]
    assert_equal 24_000, m[:annual_income]                    # 2,000 × 12
    assert_equal 4_800, m[:annual_operating_costs]            # 1,200 + 900 × 4
    assert_equal 19_200, m[:noi]
    assert_equal "0.048".to_d, m[:cap_rate]                   # 19,200 / 400,000
    assert_equal 19_200, m[:cash_on_cash] && (m[:cash_on_cash] * m[:cash_invested]).round, "no loans: no debt service"
    assert_equal "0.064".to_d, m[:cash_on_cash]               # 19,200 / 300,000
    assert_nil m[:irr], "estimates never produce an IRR"
    assert_nil m[:total_return], "income asset without actual flows: return unknown, not appreciation-only"
    assert_includes m[:missing], :actual_cash_flows

    rent = entry(2_100, TODAY - 40)
    repair = entry(-600, TODAY - 20)
    a.transaction_links.create!(user: @user, entry: rent, role: "income")
    a.transaction_links.create!(user: @user, entry: repair, role: "operating_expense")
    m = metrics(a)
    assert_equal "actual", m[:noi_basis]
    assert_equal 1_500, m[:noi], "actual 2,100 − 600 only; the 19,200 estimate is not added"
    assert_equal "101500.0".to_d, m[:total_return]            # 400,000 − 300,000 + 1,500
  end

  test "IRR from actual flows over more than a year" do
    a = asset(usage: "income_producing", purchase_price: 100_000, acquired_on: TODAY - 730)
    value(a, 100_000, TODAY)
    a.transaction_links.create!(user: @user, entry: entry(10_000, TODAY - 365), role: "income")
    a.transaction_links.create!(user: @user, entry: entry(10_000, TODAY), role: "income")
    # −100,000 then +10,000 a year for two years and 100,000 back: 10%.
    assert_in_delta 0.10, metrics(a)[:irr].to_f, 1e-3
  end

  test "a linked loan without loan payments leaves cash-on-cash unknown; a loan without principal leaves cash invested unknown" do
    a = asset(usage: "income_producing", purchase_price: 300_000)
    value(a, 320_000, TODAY)
    a.cash_flows.create!(user: @user, kind: "rental_income", amount: 1_500, frequency: "monthly")
    link = a.liability_links.create!(user: @user, bank_account: loan(200_000))
    m = metrics(a)
    assert_nil m[:annual_debt_service]
    assert_nil m[:cash_invested]
    assert_nil m[:cash_on_cash]
    a.cash_flows.create!(user: @user, kind: "debt_service", amount: 1_000, frequency: "monthly")
    link.update!(original_principal: 240_000)
    m = metrics(a)
    assert_equal 60_000, m[:cash_invested]                    # 300,000 − 240,000
    assert_equal "0.1".to_d, m[:cash_on_cash]                 # (18,000 − 12,000) / 60,000
  end

  test "disposal: realized gain from net proceeds, out of current totals" do
    a = asset(purchase_price: 200_000, acquisition_costs: 5_000, acquired_on: Date.new(2018, 3, 1))
    value(a, 260_000, Date.new(2026, 1, 1))
    a.update!(disposed_on: TODAY - 1, disposal_price: 270_000, disposal_costs: 15_000)
    m = metrics(a)
    assert_equal 50_000, m[:realized_gain]                    # 270,000 − 15,000 − 205,000
    assert_nil m[:current_value]
    portfolio = Finance::FixedAssets::Portfolio.new(user: @user, today: TODAY, currency: "USD", converter: FakeConverter.new)
    assert_equal 0, portfolio.totals[:current_value][:amount]
  end

  test "portfolio totals convert currencies and count what cannot be converted instead of treating it as 0" do
    eur = asset(currency: "EUR", purchase_price: 100_000)
    value(eur, 100_000, TODAY)
    jpy = asset(currency: "JPY", name: "Synthetic JPY", purchase_price: 1_000_000)
    value(jpy, 1_000_000, TODAY)
    usd = asset(name: "Synthetic USD", category: "vehicle", purchase_price: 20_000)
    value(usd, 15_000, TODAY)
    portfolio = Finance::FixedAssets::Portfolio.new(user: @user, today: TODAY, currency: "USD", converter: FakeConverter.new)
    assert_equal({amount: "125000.0".to_d, unknown: 1}, portfolio.totals[:current_value]) # 110,000 + 15,000; JPY has no rate
    assert_equal %w[real_estate vehicle], portfolio.allocation.map { |row| row[:category] }
    assert_in_delta 0.88, portfolio.allocation.first[:share], 1e-9   # 110,000 / 125,000
  end

  test "net worth adds held asset values once; loans are not subtracted again and equity is never added" do
    a = asset(purchase_price: 300_000)
    value(a, 400_000, TODAY)
    a.liability_links.create!(user: @user, bank_account: loan(250_000))
    excluded = asset(name: "Synthetic excluded", include_in_net_worth: false, financing_status: "fully_owned")
    value(excluded, 50_000, TODAY)
    archived = asset(name: "Synthetic archived", archived_at: Time.current)
    value(archived, 70_000, TODAY)
    portfolio = Finance::FixedAssets::Portfolio.new(user: @user, today: TODAY, currency: "USD", converter: FakeConverter.new)
    assert_equal 400_000, portfolio.net_worth_addition[:amount]
    assert_equal 200_000, portfolio.totals[:equity][:amount], "equity covers every held asset: (400,000 − 250,000) + 50,000 not in net worth"
    # The loan is already in the accounts' net worth as a liability of 250,000 (−250,000);
    # total = −250,000 + 400,000 = 150,000, the same as the equity, so nothing is counted twice.
  end

  test "a shared loan is linked once per asset, allocations stay within 100%, and a transaction belongs to one asset only" do
    a = asset
    b = asset(name: "Synthetic other")
    account = loan(1_000)
    a.liability_links.create!(user: @user, bank_account: account, allocation_percent: 60)
    assert_not a.liability_links.new(user: @user, bank_account: account).valid?, "the same loan twice on one asset"
    assert_raises(ActiveRecord::RecordNotUnique) { Finance::FixedAssetLiability.new(user: @user, fixed_asset: a, bank_account: account).save!(validate: false) }
    assert_not b.liability_links.new(user: @user, bank_account: account, allocation_percent: 50).valid?, "60% + 50% is over 100%"
    assert b.liability_links.new(user: @user, bank_account: account, allocation_percent: 40).valid?
    t = entry(-50, TODAY)
    a.transaction_links.create!(user: @user, entry: t, role: "operating_expense")
    assert_raises(ActiveRecord::RecordNotUnique) { Finance::FixedAssetTransaction.new(user: @user, fixed_asset: b, entry: t, role: "income").save!(validate: false) }
  end

  test "non-cash report changes: depreciation and valuation change in a period" do
    a = asset(category: "vehicle", purchase_price: 12_000, depreciation_method: "straight_line", useful_life_months: 120, acquired_on: Date.new(2020, 1, 1))
    value(a, 9_000, Date.new(2025, 12, 31))
    value(a, 8_000, Date.new(2026, 6, 30))
    portfolio = Finance::FixedAssets::Portfolio.new(user: @user, today: TODAY, currency: "USD", converter: FakeConverter.new)
    changes = portfolio.non_cash_changes(from: Date.new(2026, 1, 1), to: Date.new(2026, 12, 1))
    assert_equal(-1_000, changes[:revaluation])                # 8,000 − 9,000
    # Blank legacy residual = 0: 12,000 / 120 = 100 a month; the period touches 2026-01 … 2026-12 = 12 months.
    assert_equal 1_200, changes[:depreciation]
  end
end
