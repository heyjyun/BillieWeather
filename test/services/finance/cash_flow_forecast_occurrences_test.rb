require "test_helper"

# PWA-046 and PWA-047 in the forecast itself (the occurrence rules are tested in
# recurring_forecast_occurrences_test.rb). Synthetic data only; linear engine, no model is called.
class Finance::CashFlowForecastOccurrencesTest < ActiveSupport::TestCase
  setup do
    @user = create(:user)
    Finance::Profile.create!(user: @user, current_balance: "10000")
    @checking = Finance::BankAccount.create!(user: @user, manual: true, name: "Checking", account_type: "checking", currency: "USD")
  end

  def rule(method, start_on:, amount: "1000")
    Finance::RecurringRule.create!(user: @user, name: "Rent", frequency: "monthly", interval: 1, start_on: start_on,
      template: {"kind" => "expense", "amount" => amount, "account_id" => @checking.id.to_s, "recording_method" => method})
  end

  def forecast(**options) = Finance::CashFlowForecast.new(user: @user, days: 30, engine: "linear", **options).to_h

  test "a forecast_only rule started months ago is not deducted once per elapsed period (PWA-046)" do
    travel_to Time.zone.local(2026, 12, 9, 12) do
      rule("forecast_only", start_on: Date.new(2026, 1, 1))
      Finance::RecurringPoster.call(user: @user, today: @user.finance_today)
      result = forecast
      assert_equal BigDecimal(10000), result[:points].first[:balance], "before the repair: -2000 (twelve past occurrences deducted today)"
      assert_equal BigDecimal(9000), result[:projected_balance], "only the occurrence of 2027-01-01 is ahead"
      assert_equal [Date.new(2027, 1, 1)], result[:recurring_occurrences].map { |o| o[:date] }
    end
  end

  test "a confirm_before_recording rule counts the one occurrence that waits for the person, once" do
    travel_to Time.zone.local(2026, 12, 9, 12) do
      rule("confirm_before_recording", start_on: Date.new(2026, 1, 1))
      result = forecast
      assert_equal BigDecimal(9000), result[:points].first[:balance]
      assert_equal BigDecimal(8000), result[:projected_balance]
    end
  end

  test "a smart_match occurrence that waits for review of a real payment is not deducted again" do
    travel_to Time.zone.local(2026, 12, 9, 12) do
      r = rule("smart_match", start_on: Date.new(2026, 12, 1))
      2.times do |i|
        Finance::Transaction.create!(user: @user, bank_account: @checking, booked_on: Date.new(2026, 12, 1) + i, description: "LANDLORD LLC",
          amount: "-1000", category: "Housing", kind: "expense", entry_origin: "manual")
      end
      result = Finance::RecurringPoster.call(user: @user, today: @user.finance_today)
      assert_equal 0, result[:posted]
      assert_equal Date.new(2026, 12, 1), r.reload.next_on, "two candidates: pending, nothing posted, next_on not advanced"
      projection = forecast
      # The payment is already in the balance: today's point is the balance itself, with no occurrence deducted.
      assert_equal projection[:current_balance], projection[:points].first[:balance]
      assert_equal [Date.new(2027, 1, 1)], projection[:recurring_occurrences].map { |o| o[:date] }
    end
  end

  test "receivable income is counted once when expected collections are folded in (PWA-047)" do
    travel_to Time.zone.local(2026, 12, 9, 12) do
      today = @user.finance_today
      customer = Finance::ReceivableCustomer.create!(user: @user, name: "Acme")
      3.times do |i|
        received = today - 80 + i * 30
        income = Finance::Ledger.new(@user).create(kind: "income", amount: "3000", account_id: @checking.id, booked_on: received, description: "ACME PAYMENT")
        invoice = Finance::ReceivableInvoice.create!(user: @user, customer: customer, amount: 3000, currency: "USD", issued_on: received - 20, due_on: received)
        invoice.record_payment!(amount: 3000, received_on: received, ledger_transaction_id: Array(income).first.id)
      end
      Finance::Ledger.new(@user).create(kind: "income", amount: "810", account_id: @checking.id, booked_on: today - 80, description: "OTHER INCOME")
      Finance::ReceivableInvoice.create!(user: @user, customer: customer, amount: 3000, currency: "USD", issued_on: today - 10, due_on: today + 10)

      plain = forecast
      folded = forecast(fold_expected_collections: true)
      assert_equal 1, folded[:expected_collections].size
      collected = folded[:expected_collections].sum { |entry| entry[:expected_amount] }
      assert_operator collected, :>, 0
      # The baseline of the folded forecast no longer contains the 9000 of invoice payments: only the other income.
      assert_equal BigDecimal("10.00"), folded[:daily_income], "810 over 81 days; before the repair the average also held the invoice payments"
      assert_operator plain[:daily_income], :>, BigDecimal(100), "without the fold the history is the only source and stays whole"
      assert_equal Finance::ReceivablePayment.forecast_exclusions(@user, as_of: today), folded[:excluded_income_ids]
      assert_equal 3, folded[:excluded_income_ids].size, "the snapshot records them so reconciliation compares like with like"
      assert_empty plain[:excluded_income_ids]
      assert_equal (folded[:current_balance] + folded[:daily_income] * 30 - folded[:daily_expenses] * 30 + collected).round(2), folded[:projected_balance].round(2)
    end
  end

  test "without an open invoice nothing is folded and the baseline keeps the invoice income" do
    travel_to Time.zone.local(2026, 12, 9, 12) do
      today = @user.finance_today
      customer = Finance::ReceivableCustomer.create!(user: @user, name: "Acme")
      income = Finance::Ledger.new(@user).create(kind: "income", amount: "3000", account_id: @checking.id, booked_on: today - 29, description: "ACME PAYMENT")
      invoice = Finance::ReceivableInvoice.create!(user: @user, customer: customer, amount: 3000, currency: "USD", issued_on: today - 40, due_on: today - 29)
      invoice.record_payment!(amount: 3000, received_on: today - 29, ledger_transaction_id: Array(income).first.id)
      folded = forecast(fold_expected_collections: true)
      assert_empty folded[:expected_collections]
      assert_equal BigDecimal(100), folded[:daily_income]
    end
  end
end
