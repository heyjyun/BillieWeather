require "test_helper"
require "ostruct"

# Disposal, impairment indicator, register/CSV and the legacy-column fallback. Pure Ruby, no records.
class Finance::FixedAssets::Accounting::DisposalRegisterTest < ActiveSupport::TestCase
  Accounting = Finance::FixedAssets::Accounting

  def d(value) = BigDecimal(value.to_s)

  LegacyAsset = Struct.new(:id, :name, :accounting, :cost_basis, :acquired_on, :useful_life_months, :residual_value,
    :depreciation_method, :category, :status, :currency, keyword_init: true)

  test "disposal gain with remaining debt" do
    r = Accounting::Disposal.calculate(carrying_amount: 8000, proceeds: 9500, costs: 500, remaining_debt: 3000)
    # Net 9,500 − 500 = 9,000; gain 9,000 − 8,000 = 1,000; cash after the 3,000 loan = 6,000.
    assert_equal({net_proceeds: d(9000), gain_or_loss: d(1000), cash_after_debt: d(6000)}, r)
  end

  test "disposal loss never assumes the loan is settled" do
    r = Accounting::Disposal.calculate(carrying_amount: "8000", proceeds: "7000", costs: "200")
    # Net 7,000 − 200 = 6,800; loss 6,800 − 8,000 = −1,200; no debt given → nil, not 6,800.
    assert_equal d(6800), r[:net_proceeds]
    assert_equal d(-1200), r[:gain_or_loss]
    assert_nil r[:cash_after_debt]
  end

  test "impairment is evaluated for display only" do
    # Recoverable 6,500 < carrying 8,000 → indicated, loss 1,500, never posted.
    assert_equal({indicated: true, loss: d(1500), known: true, posted: false},
      Accounting::Impairment.evaluate(carrying_amount: 8000, recoverable_amount: 6500))
    assert_equal({indicated: false, loss: nil, known: true, posted: false},
      Accounting::Impairment.evaluate(carrying_amount: 8000, recoverable_amount: 9000))
    assert_equal false, Accounting::Impairment.evaluate(carrying_amount: 8000, recoverable_amount: nil)[:known]
  end

  test "legacy columns fill blank accounting keys" do
    asset = LegacyAsset.new(accounting: {"method" => ""}, cost_basis: d(12_000), acquired_on: Date.new(2025, 1, 10),
      useful_life_months: 60, residual_value: d(2000), depreciation_method: "declining_balance", currency: "USD")
    policy = Accounting::Policy.from_asset(asset)
    # Legacy declining was 2 / life → double_declining.
    assert_equal "double_declining", policy.method
    assert_equal d(12_000), policy.capitalized_cost
    assert_equal Date.new(2025, 1, 10), policy.in_service_date
    assert_equal 60, policy.useful_life_months
    # Legacy fields keep their original convention (no silent change of historical figures).
    assert_equal "elapsed_months", policy.convention

    assert_equal "not_specified", Accounting::Policy.from_asset(asset.dup.tap { it.depreciation_method = "none" }).method
    assert_equal "straight_line",
      Accounting::Policy.from_asset(asset.dup.tap { it.depreciation_method = "straight_line" }).method

    # Accounting keys win over legacy columns.
    overridden = asset.dup.tap { it.accounting = {method: "straight_line", capitalized_cost: "15000"} }
    policy = Accounting::Policy.from_asset(overridden)
    assert_equal ["straight_line", d(15_000)], [policy.method, policy.capitalized_cost]

    # OpenStruct with only some fields works too.
    assert_equal :incomplete, Accounting::Engine.new(Accounting::Policy.from_asset(OpenStruct.new(cost_basis: 1))).status
  end

  test "register rows and CSV neutralise formula injection" do
    good = LegacyAsset.new(id: 1, name: "=HYPERLINK(\"http://x\")", accounting: {"asset_ref" => "FA-001",
                                                                                 "classification" => "ppe"}, cost_basis: d(12_000), acquired_on: Date.new(2025, 1, 10), useful_life_months: 60,
      residual_value: d(2000), depreciation_method: "straight_line", status: "active", currency: "USD")
    bare = OpenStruct.new(id: 2, name: "@SUM(A1)", accounting: {}, status: "active", currency: "EUR")
    rows = Accounting::Register.rows([good, bare], on: Date.new(2025, 3, 20))

    assert_equal "FA-001", rows[0][:asset_ref]
    assert_equal "ppe", rows[0][:classification]
    # Legacy fields, original convention: 2 whole months (Jan 10 → Mar 20) × 10,000 / 60 = 333.33; NBV 11,666.67.
    assert_equal d("333.33"), rows[0][:accumulated_depreciation]
    assert_equal d("11666.67"), rows[0][:net_book_value]
    assert_equal :ok, rows[0][:engine_status]
    assert_nil rows[1][:asset_ref]
    assert_equal :incomplete, rows[1][:engine_status]

    csv = Accounting::Register.to_csv(rows, headers: {asset_ref: "Ref", name: "Name", net_book_value: "NBV",
                                                      current_period_depreciation: "This month", engine_status: "Engine"})
    lines = CSV.parse(csv)
    assert_equal ["Ref", "Name", "NBV", "This month", "Engine"], lines[0]
    # Original convention rounds the book value once: 11,833.33 (end of February) − 11,666.67 = 166.66 this month.
    assert_equal ["FA-001", "'=HYPERLINK(\"http://x\")", "11666.67", "166.66", "ok"], lines[1]
    assert_equal [nil, "'@SUM(A1)", nil, nil, "incomplete"], lines[2]

    # + and - text is neutralised; a negative amount is data and stays numeric.
    plain = Accounting::Register.to_csv([{name: "+1", note: "-2", amount: d("-5.5")}], headers: %i[name note amount])
    assert_equal ["'+1", "'-2", "-5.50"], CSV.parse(plain)[1]
  end
end
