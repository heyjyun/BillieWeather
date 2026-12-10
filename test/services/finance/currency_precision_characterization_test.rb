require "test_helper"

# Pins TODAY's currency-precision behavior at the known problem points, so a later fix (owner decision D5, docs/campaigns/
# task-01/CURRENCY-PRECISION.md) is a deliberate, visible change to these assertions. Each test names the finding of the doc.
#
# Two kinds of test live here, and the names say which:
# - "KNOWN DEFECT Fn": today's value is wrong. The test pins the observed wrong value AND states the correct behavior with
#   `assert_known_defect`, which passes only while that correct assertion still fails. The day the defect is fixed the
#   test fails with "now fixed": delete the wrapper and the pin of the old value, keep the correct assertion.
# - "LIMIT Fn": by design today (a column or validator caps precision at 2 places); not a defect to fix before D5.
# Currency precision itself is Task 01's plan. This file never changes production behavior.
class Finance::CurrencyPrecisionCharacterizationTest < ActiveSupport::TestCase
  Account = Struct.new(:id, :currency)

  # Runs the block, which states the CORRECT behavior, and requires it to fail today (an assertion failure, not an error).
  def assert_known_defect(finding)
    yield
  rescue Minitest::Assertion
    nil
  else
    flunk "#{finding} now behaves correctly: remove assert_known_defect and the pin of the old wrong value in this test"
  end

  # Doc section 3, F1: the JSON edge scales by 100 whatever the currency's exponent. JPY is consistent with the client
  # (which divides by 100, so 1000 yen travels as 100000) but a third decimal is dropped silently.
  test "KNOWN DEFECT F1: OverviewData#cents and AccountTableData#cents multiply by 100 for every currency and round half-up" do
    [Finance::OverviewData, Finance::AccountTableData].each do |klass|
      cents = ->(value) { klass.allocate.send(:cents, BigDecimal(value)) }
      assert_known_defect("F1 #{klass}") { assert_equal BigDecimal("1.234"), BigDecimal(cents.("1.234")) / 100, "a KWD settled amount must survive the wire" }
      assert_equal 100_000, cents.("1000"), "JPY 1000 travels as 100000 (scale-2 storage cents, not minor units)"
      assert_equal 123, cents.("1.234"), "KWD 1.234 loses its third decimal (latent: the ledger cannot store it; live for settled_amount, numeric(28,4))"
      assert_equal 125, cents.("1.245"), "BigDecimal#round is half-up here, Registry.fixed is half-even"
      assert_equal(-125, cents.("-1.245"))
    end
  end

  # Doc F2: Ledger#money! and Domain.entry_problems hard-code 2 places; Ledger#validate! then applies the account currency's own places.
  test "LIMIT F2: the ledger refuses 1.234 KWD (hard-coded 2 places) and 1.5 JPY (currency places)" do
    ledger = Finance::Ledger.allocate
    error = assert_raises(Finance::Ledger::Invalid) { ledger.send(:money!, "1.234") }
    assert_equal ["amount_precision"], error.codes
    assert_equal BigDecimal("1.25"), ledger.send(:money!, "1.250")
    assert_equal BigDecimal("1.5"), ledger.send(:money!, "1.5") # two places pass money!; JPY is refused later by validate!

    assert_includes Finance::Domain.entry_problems(kind: "expense", amount: "1.234", occurred_on: Date.current, account_id: 1), "amount_precision"
    base = {kind: "expense", booked_on: Date.current}
    assert_raises(Finance::Ledger::Invalid) { ledger.send(:validate!, base.merge(amount: "1.5"), Account.new(1, "JPY")) }
    assert_nothing_raised { ledger.send(:validate!, base.merge(amount: "150"), Account.new(1, "JPY")) }
    assert_nothing_raised { ledger.send(:validate!, base.merge(amount: "1.50"), Account.new(1, "USD")) }
  end

  # Doc F3: min(2, places). Both 3-decimal currencies are capped at the column's 2 places; 1.250 is a 2-place value.
  test "LIMIT F3: the opening-balance validator caps every currency at 2 places" do
    user = create(:onboarded_user)
    check = lambda do |currency, value|
      account = Finance::BankAccount.new(user: user, name: "Probe", account_type: "checking", currency: currency, opening_balance: value)
      account.valid?
      account.errors.of_kind?(:opening_balance, :invalid)
    end
    assert check.("BHD", "0.125"), "BHD 0.125 is refused"
    assert check.("KWD", "1.234"), "KWD 1.234 is refused"
    refute check.("KWD", "1.250"), "KWD 1.250 equals a 2-place value and is accepted"
    refute check.("KWD", "1.25")
    assert check.("JPY", "1000.5"), "JPY allows no fraction"
    refute check.("JPY", "1000")
  end

  # Doc F4: the model validator is currency-blind (2 places) while the ledger is currency-aware.
  test "LIMIT F4 (currency-blind validator, closed by Task 01 stage 2): Transaction#amount_has_cent_precision refuses a third decimal and accepts a JPY fraction" do
    kwd = Finance::Transaction.new(amount: "1.234")
    kwd.valid?
    assert kwd.errors.of_kind?(:amount, :cent_precision)
    yen = Finance::Transaction.new(amount: "100.50")
    yen.valid?
    refute yen.errors.of_kind?(:amount, :cent_precision), "JPY 100.50 passes the model validator although JPY has no minor unit"
  end

  # Doc F5: imports use insert_all! and skip every validator; PostgreSQL rounds to the column scale without an error.
  test "KNOWN DEFECT F5: insert_all! stores 1.234 as 1.23 without complaint" do
    user = create(:onboarded_user)
    row = {user_id: user.id, booked_on: Date.current, description: "probe", original_description: "probe", amount: BigDecimal("1.234"), entry_origin: "manual", created_at: Time.current, updated_at: Time.current}
    assert_known_defect("F5") { assert_raises(StandardError, "a value the column cannot hold must be refused, not rounded") { Finance::Transaction.insert_all!([row], returning: [:id]) } }
    id = Finance::Transaction.insert_all!([row], returning: [:id]).rows.flatten.first
    assert_equal BigDecimal("1.23"), Finance::Transaction.find(id).amount
    id = Finance::Transaction.insert_all!([row.merge(amount: BigDecimal("1.235"))], returning: [:id]).rows.flatten.first
    assert_equal BigDecimal("1.24"), Finance::Transaction.find(id).amount, "PostgreSQL rounds half away from zero"
  end

  # Doc F6: two rounding modes meet on the same value. Registry.fixed (conversion, totals) is half-even; BigDecimal#round
  # (fixed assets, forecast, Billie text, tax) is half-up.
  test "KNOWN DEFECT F6: BigDecimal#round(2) and Registry.fixed disagree on exact halves" do
    assert_known_defect("F6") { assert_equal Finance::Fx::Registry.fixed(Rational("500.005"), 2), BigDecimal("500.005").round(2).to_s("F") }
    assert_equal BigDecimal("500.01"), BigDecimal("500.005").round(2)
    assert_equal "500.00", Finance::Fx::Registry.fixed(Rational("500.005"), 2)
    assert_equal BigDecimal("500.02"), BigDecimal("500.015").round(2)
    assert_equal "500.02", Finance::Fx::Registry.fixed(Rational("500.015"), 2)
  end

  # Doc F7: display uses the currency's places; the wire/JSON text helpers use a fixed 2.
  test "LIMIT F7: finance_money follows the currency's places while text helpers keep two decimals" do
    helper = ApplicationController.helpers
    assert_equal "JPY 1,001", helper.finance_money(BigDecimal("1000.5"), "JPY")
    assert_equal "KWD 1.234", helper.finance_money(BigDecimal("1.234"), "KWD")
    assert_equal "$1.23", helper.finance_money(BigDecimal("1.234"), "USD")
    assert_equal "1000.00", Finance::BillieResponse.send(:decimal, BigDecimal("1000")), "JPY text on the Billie wire carries .00"
    assert_equal "1.23", Finance::BillieResponse.send(:decimal, BigDecimal("1.234")), "a third decimal is dropped"
  end

  # Doc F8: fixed assets, forecast and budget math round to 2 places for every currency.
  # The calculators are not cheaply reachable without a full fixture world, so the shared idiom is pinned: 1000 yen
  # split in thirds is carried as 333.33 yen (fixed_assets/metrics.rb:123, portfolio.rb:130, cash_flow_forecast.rb:51).
  test "KNOWN DEFECT F8: forecast and fixed-asset scaling keep two decimals even for a zero-decimal currency" do
    assert_known_defect("F8") { assert_equal BigDecimal("333"), (BigDecimal("1000") / 3).round(2), "a yen split carries whole yen" }
    assert_equal BigDecimal("333.33"), (BigDecimal("1000") / 3).round(2)
    assert_equal BigDecimal("333"), Finance::MoneyUnits.round(BigDecimal("1000") / 3, "JPY")
  end

  # Doc F9: budget unit step is min(2, places): a 3-decimal planning currency steps by 0.01.
  test "LIMIT F9: Budget#unit_amount is a whole unit for JPY and one hundredth for USD and KWD" do
    step = ->(currency) { Finance::Budget.new(currency: currency).unit_amount }
    assert_equal BigDecimal("1"), step.("JPY")
    assert_equal BigDecimal("0.01"), step.("USD")
    assert_equal BigDecimal("0.01"), step.("KWD")
  end
end
