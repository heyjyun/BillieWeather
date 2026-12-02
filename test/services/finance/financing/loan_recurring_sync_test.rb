require "test_helper"

# Finance::Financing::LoanRecurringSync and the Cash Flow Forecast: one recurring rule per loan, the payment
# counted exactly once (never again from the loan terms, never again after it was recorded). Synthetic data only.
class Finance::Financing::LoanRecurringSyncTest < ActiveSupport::TestCase
  Sync = Finance::Financing::LoanRecurringSync

  setup do
    @user = create(:onboarded_user)
    Finance::Profile.find_or_create_by!(user_id: @user.id) { |profile| profile.currency = "USD" }
    Finance::Profile.where(user_id: @user.id).update_all(current_balance: 1000, currency: "USD")
    @today = @user.finance_today
    @checking = @user.finance_bank_accounts.create!(manual: true, name: "Synthetic checking", account_type: "checking", currency: "USD",
      opening_balance: 1000, opening_balance_on: @today - 30)
    @loan = @user.finance_bank_accounts.create!(manual: true, name: "Synthetic car loan", account_type: "loan", currency: "USD",
      opening_balance: -10_000, opening_balance_on: @today - 30)
    @terms = Finance::LoanTerms.create!(user: @user, bank_account: @loan, contractual_rate: 6, payment_frequency: "monthly",
      scheduled_payment: "200", next_payment_on: @today + 2, maturity_on: @today + 2 + 365 * 4, status: "active")
  end

  def forecast_end_balance
    Finance::CashFlowForecast.new(user: @user, days: 10, engine: "linear").to_h[:points].last[:balance]
  end

  test "creates one forecast-only transfer rule from the terms after confirmation and refuses a second" do
    sync = Sync.new(@user)
    assert_equal "confirm_required", assert_raises(Sync::Refused) { sync.create!(@loan, @terms, @checking, confirmed: false) }.code
    assert_equal 0, Finance::RecurringRule.where(user_id: @user.id).count

    rule = sync.create!(@loan, @terms, @checking, confirmed: true)
    assert_equal "transfer", rule.kind
    assert_equal "200.0", rule.template["amount"]
    assert_equal [@checking.id, @loan.id], [rule.template["account_id"], rule.template["to_account_id"]]
    assert_equal ["monthly", 1, @today + 2, @terms.maturity_on], [rule.frequency, rule.interval, rule.start_on, rule.end_on]
    assert_equal "forecast_only", rule.recording_method
    assert rule.never_auto_post?
    assert Finance::AuditEvent.exists?(user_id: @user.id, subject_type: "RecurringRule", subject_id: rule.id.to_s, action: "create")

    assert_equal rule, sync.rule_for(@loan)
    assert_equal "rule_exists", assert_raises(Sync::Refused) { sync.create!(@loan, @terms, @checking, confirmed: true) }.code
    rule.update!(paused: true)
    assert_equal "rule_exists", assert_raises(Sync::Refused) { sync.create!(@loan, @terms, @checking, confirmed: true) }.code
    assert_equal 1, Finance::RecurringRule.where(user_id: @user.id).count
  end

  test "refuses incomplete terms, semimonthly schedules and foreign accounts" do
    sync = Sync.new(@user)
    @terms.update!(scheduled_payment: nil)
    assert_equal "scheduled_payment_missing", assert_raises(Sync::Refused) { sync.plan(@loan, @terms, @checking) }.code
    @terms.update!(scheduled_payment: 200, payment_frequency: "semimonthly")
    assert_equal "frequency_unsupported", assert_raises(Sync::Refused) { sync.plan(@loan, @terms, @checking) }.code
    @terms.update!(payment_frequency: "biweekly", next_payment_on: nil)
    assert_equal "next_payment_missing", assert_raises(Sync::Refused) { sync.plan(@loan, @terms, @checking) }.code
    @terms.update!(next_payment_on: @today)
    assert_equal ["weekly", 2], sync.plan(@loan, @terms, @checking).then { |plan| [plan.frequency, plan.interval] }
    assert_equal "terms_missing", assert_raises(Sync::Refused) { sync.plan(@loan, nil, @checking) }.code
    other = create(:onboarded_user)
    foreign = other.finance_bank_accounts.create!(manual: true, name: "Other checking", account_type: "checking", currency: "USD")
    assert_equal "from_account_invalid", assert_raises(Sync::Refused) { sync.plan(@loan, @terms, foreign) }.code
    assert_equal "loan_invalid", assert_raises(Sync::Refused) { Sync.new(other).plan(@loan, @terms, foreign) }.code
  end

  test "forecast counts the loan payment exactly once: from the rule, never from the terms" do
    assert_equal BigDecimal(1000), forecast_end_balance # terms alone add nothing
    Sync.new(@user).create!(@loan, @terms, @checking, confirmed: true)
    assert_equal BigDecimal(800), forecast_end_balance # one 200 payment on today + 2
  end

  test "a recorded repayment marks the rule occurrence paid, so the forecast does not count it again" do
    rule = Sync.new(@user).create!(@loan, @terms, @checking, confirmed: true)
    Finance::Financing::RepaymentRecorder.new(@user).record(loan_account_id: @loan.id, from_account_id: @checking.id,
      booked_on: @today, payment: "200", interest: "50", client_key: "paid-early")
    tagged = Finance::Transaction.where(user_id: @user.id, recurring_rule_id: rule.id)
    assert_equal [[@today + 2, "expense"]], tagged.pluck(:recurring_on, :kind)
    assert_equal BigDecimal(1000), forecast_end_balance
    # The interest expense is not part of the statistical baseline either (it belongs to the rule occurrence).
    assert_equal BigDecimal(0), Finance::CashFlowForecast.new(user: @user, days: 10, engine: "linear").to_h[:daily_expenses]
  end

  test "checking -> savings and card payment rules still have no effect" do
    savings = @user.finance_bank_accounts.create!(manual: true, name: "Savings", account_type: "savings", currency: "USD")
    card = @user.finance_bank_accounts.create!(manual: true, name: "Card", account_type: "credit_card", currency: "USD")
    [savings, card].each do |target|
      Finance::RecurringRule.create!(user: @user, name: "R", frequency: "monthly", interval: 1, start_on: @today + 1,
        template: {"kind" => "transfer", "amount" => "300", "account_id" => @checking.id.to_s, "to_account_id" => target.id.to_s})
    end
    assert_equal BigDecimal(1000), forecast_end_balance
  end
end
