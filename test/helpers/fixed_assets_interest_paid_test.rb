require "test_helper"

# The Fixed Assets "interest paid" figure reads the Financing Engine's recorded repayments (LoanPayments#totals); the
# fixed-rate schedule estimate is only a labelled fallback when nothing was recorded.
class FixedAssetsInterestPaidHelperTest < ActionView::TestCase
  include FixedAssetsHelper

  setup do
    @user = create(:onboarded_user)
    Finance::Profile.find_or_create_by!(user_id: @user.id) { |profile| profile.currency = "USD" }
    checking = @user.finance_bank_accounts.create!(manual: true, name: "Synthetic checking", account_type: "checking", currency: "USD", opening_balance: 9000)
    @loan = @user.finance_bank_accounts.create!(manual: true, name: "Synthetic auto loan", account_type: "loan", currency: "USD", opening_balance: -20_000)
    @terms = Finance::LoanTerms.create!(user: @user, bank_account: @loan, contractual_rate: 6, payment_frequency: "monthly", scheduled_payment: 400,
      original_principal: 20_000, term_months: 60, origination_on: @user.finance_today - 90, status: "active")
    @checking = checking
  end

  def current_user = @user
  def finance_today = @user.finance_today

  test "no recorded repayment: nil, so the labelled estimate is used" do
    assert_nil asset_recorded_interest([@terms])
  end

  test "recorded repayments give the interest actually recorded, undone ones excluded" do
    recorder = Finance::Financing::RepaymentRecorder.new(@user)
    recorder.record(loan_account_id: @loan.id, from_account_id: @checking.id, booked_on: finance_today - 30, payment: "400", interest: "100", client_key: "h-1")
    second = recorder.record(loan_account_id: @loan.id, from_account_id: @checking.id, booked_on: finance_today, payment: "400", interest: "98.50", client_key: "h-2")
    assert_equal BigDecimal("198.50"), asset_recorded_interest([@terms])
    recorder.undo(second.event.id)
    @asset_repayment_totals = nil
    assert_equal BigDecimal(100), asset_recorded_interest([@terms])
  end
end
