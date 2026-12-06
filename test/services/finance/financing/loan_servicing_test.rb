require "test_helper"

# Finance::Financing::LoanServicing: loan-level day count, fees / escrow per payment and effective-dated rate history,
# audited and undoable; historical interest uses the rates in force over each payment's own period. Synthetic data only.
class Finance::Financing::LoanServicingTest < ActiveSupport::TestCase
  Servicing = Finance::Financing::LoanServicing
  Split = Finance::Financing::RepaymentSplit

  setup do
    @user = create(:onboarded_user)
    Finance::Profile.find_or_create_by!(user_id: @user.id) { |profile| profile.currency = "USD" }
    @today = @user.finance_today
    @checking = @user.finance_bank_accounts.create!(manual: true, name: "Synthetic checking", account_type: "checking", currency: "USD",
      opening_balance: 50_000, opening_balance_on: @today - 400)
    @loan = @user.finance_bank_accounts.create!(manual: true, name: "Synthetic mortgage", account_type: "loan", currency: "USD",
      opening_balance: -100_000, opening_balance_on: @today - 400)
    @terms = Finance::LoanTerms.create!(user: @user, bank_account: @loan, contractual_rate: 6, payment_frequency: "monthly",
      scheduled_payment: "800", next_payment_on: @today + 5, origination_on: @today - 400, status: "active")
  end

  def servicing = Servicing.new(@user)

  test "defaults without a stored profile: periodic, no fees or escrow, the terms rate on every date" do
    profile = servicing.for(@loan)
    assert_equal ["periodic", nil, nil, [], false], [profile.day_count, profile.fees, profile.escrow, profile.periods, profile.stored]
    assert_equal BigDecimal(6), profile.rate_on(@today, fallback: @terms.contractual_rate)
  end

  test "settings are audited, re-sync the repayment rule amount and can be undone" do
    rule = Finance::Financing::LoanRecurringSync.new(@user).create!(@loan, @terms, @checking, confirmed: true)
    assert_equal "800.0", rule.template["amount"]
    event = servicing.update!(@loan, day_count: "actual_365", fees: "5", escrow: "300")
    profile = servicing.for(@loan)
    assert_equal ["actual_365", BigDecimal(5), BigDecimal(300)], [profile.day_count, profile.fees, profile.escrow]
    assert_equal "1105.0", rule.reload.template["amount"], "rule amount = scheduled payment + fees + escrow"
    assert_equal "update", event.action
    servicing.undo!(event.id)
    assert_equal ["periodic", nil, nil], servicing.for(@loan).then { |p| [p.day_count, p.fees, p.escrow] }
    assert_equal "800.0", rule.reload.template["amount"]
    assert_raises(Servicing::Invalid) { servicing.update!(@loan, day_count: "actual_actual") }
    assert_raises(Servicing::Invalid) { servicing.update!(@loan, fees: "-1") }
  end

  test "a rate change keeps the earlier rate as history, updates the current rate, and undo refuses after a later change" do
    first = servicing.add_rate!(@loan, effective_on: @today - 100, annual_rate: "7.5", note: "Reset")
    profile = servicing.for(@loan)
    assert_equal [nil, @today - 100], profile.periods.map(&:effective_on)
    assert_equal [BigDecimal(6), BigDecimal("7.5")], profile.periods.map(&:annual_rate)
    assert_equal BigDecimal(6), profile.rate_on(@today - 101)
    assert_equal BigDecimal("7.5"), profile.rate_on(@today)
    assert_equal BigDecimal("7.5"), @terms.reload.contractual_rate, "the terms show the rate in force today"
    assert profile.variable?

    servicing.add_rate!(@loan, effective_on: @today - 10, annual_rate: "7")
    assert_raises(Servicing::Invalid) { servicing.undo!(first.id) } # changed since
    servicing.remove_rate!(@loan, effective_on: (@today - 10).iso8601)
    assert_equal BigDecimal("7.5"), @terms.reload.contractual_rate
    assert_raises(Servicing::Invalid) { servicing.add_rate!(@loan, effective_on: @today - 500, annual_rate: "5") }
    assert_raises(Servicing::Invalid) { servicing.add_rate!(@loan, effective_on: @today, annual_rate: "120") }
  end

  test "interest of a period spanning a rate change uses each rate for its days (actual/365 and periodic)" do
    servicing.add_rate!(@loan, effective_on: Date.new(2026, 3, 11), annual_rate: "8")
    profile = servicing.for(@loan)
    from = Date.new(2026, 3, 1)
    to = Date.new(2026, 3, 31)
    # 10 days at 6% + 20 days at 8% on 100,000, actual/365.
    expected = (BigDecimal(100_000) * (BigDecimal("0.06") * 10 + BigDecimal("0.08") * 20) / 365).round(2)
    actual = Split.call(terms: @terms, owed: "100000", payment: "1500", on: to, period_start: from, day_count: "actual_365", servicing: profile)
    assert_equal expected, actual.value.interest
    periodic = Split.call(terms: @terms, owed: "100000", payment: "1500", on: to, period_start: from, day_count: "periodic", servicing: profile)
    assert_equal (BigDecimal(100_000) * (BigDecimal("0.005") * 10 + BigDecimal("0.08") / 12 * 20) / 30).round(2), periodic.value.interest
  end

  test "a recurring loan occurrence and a historical correction both use the rate in force at that time" do
    rule = Finance::Financing::LoanRecurringSync.new(@user).create!(@loan, @terms, @checking, confirmed: true)
    servicing.add_rate!(@loan, effective_on: @today - 45, annual_rate: "9")
    loans = Finance::Financing::LoanPayments.new(@user, today: @today)
    old = Finance::Ledger.new(@user).create({kind: "transfer", account_id: @checking.id, to_account_id: @loan.id, amount: "800", booked_on: (@today - 60).iso8601}, loan_payment: "restore")
    candidate = loans.unallocated_payments(loan: @loan).find { |c| c.transfer.id == old.id }
    assert_equal BigDecimal("500.00"), candidate.estimate, "6% on 100,000 for the month before the reset"
    rule.update!(start_on: @today - 1, next_on: @today - 1)
    split = Finance::Financing::LoanPayments.new(@user, today: @today).scheduled_split(rule, @today - 1)
    # 99,200 owed after the earlier (unsplit) payment; 15 days at 6% then 44 days at 9%, periodic, prorated by days.
    expected = (BigDecimal(99_200) * (BigDecimal("0.06") / 12 * 15 + BigDecimal("0.09") / 12 * 44) / 59).round(2)
    assert_equal expected, split.value.interest
  end

  test "an existing insight document survives upgrade and a newer rollback-era write wins" do
    doc = {"schema" => 1, "bank_account_id" => @loan.id, "version" => 3, "day_count" => "periodic",
           "fees" => "4.25", "escrow" => nil, "rate_periods" => []}
    old = Finance::Insight.create!(user: @user, kind: "loan_servicing", source: "rules", generated_at: Time.current, content: doc)
    assert_equal BigDecimal("4.25"), servicing.for(@loan).fees
    servicing.update!(@loan, escrow: "10")
    profile = Finance::LoanServicingProfile.find_by!(bank_account_id: @loan.id)
    assert_equal [4, BigDecimal("4.25"), 10.to_d], [profile.version, profile.fees, profile.escrow]
    old.reload.update!(content: old.content.merge("version" => 5, "fees" => "7.50"))
    assert_equal BigDecimal("7.50"), servicing.for(@loan).fees
  end

  test "stored per person: another person cannot read or change it; the store is not an insight" do
    servicing.update!(@loan, escrow: "200")
    other = create(:onboarded_user)
    assert_raises(Servicing::Invalid) { Servicing.new(other).update!(@loan, escrow: "1") }
    assert_nil Servicing.new(other).for(@loan).escrow
    assert_equal 0, @user.finance_insights.general.count
    assert_equal 0, @user.finance_insights.tax.count
    assert_equal 1, @user.finance_insights.where(kind: "loan_servicing").count
    assert_equal 200.to_d, Finance::LoanServicingProfile.find_by!(user_id: @user.id, bank_account_id: @loan.id).escrow
  end

  test "a repayment recorded on the Financing page uses the loan's escrow and day count" do
    servicing.update!(@loan, escrow: "250")
    recorder = Finance::Financing::RepaymentRecorder.new(@user)
    preview = recorder.preview(loan: @loan, payment: "1050", on: @today, interest: "500", fees: nil, escrow: BigDecimal(250))
    assert_equal BigDecimal(300), preview.value.principal
  end
end
