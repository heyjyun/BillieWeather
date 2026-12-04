require "test_helper"

class Finance::CashFlowForecastTest < ActiveSupport::TestCase
  setup do
    @user = create(:user)
    Finance::Profile.create!(user: @user, current_balance: "1000")
    @statement = Finance::Statement.create!(user: @user, filename: "test.csv", currency: "USD", sha256: "a" * 64, transaction_count: 2)
  end

  test "uses calendar days including quiet days and projects from entered cash balance" do
    travel_to Time.zone.local(2026, 11, 6, 12) do
      transaction("300", @user.finance_today - 9)
      transaction("-100", @user.finance_today)
      result = Finance::CashFlowForecast.new(user: @user, days: 30).to_h
      assert result[:balance_complete]
      assert_empty result[:evidence_warnings]
      assert_equal 10, result[:history_days]
      assert_equal BigDecimal(30), result[:daily_income]
      assert_equal BigDecimal(10), result[:daily_expenses]
      assert_equal BigDecimal(1600), result[:projected_balance]
      assert_equal BigDecimal(1000), result[:points].first[:balance]
      assert_equal @user.finance_today + 30, result[:points].last[:date]
    end
  end

  test "scenario percentages change income and expense streams independently" do
    transaction("300", @user.finance_today - 9)
    transaction("-100", @user.finance_today)
    result = Finance::CashFlowForecast.new(user: @user, days: 10, income_adjustment: -100, expense_adjustment: 100).to_h
    assert_equal BigDecimal(0), result[:daily_income]
    assert_equal BigDecimal(20), result[:daily_expenses]
    assert_equal BigDecimal(800), result[:projected_balance]
  end

  test "transfers excluded and future transactions do not drive forecasts" do
    transaction("-1000", @user.finance_today + 1)
    transaction("-1000", @user.finance_today - 1, category: "Transfers")
    transaction("-1000", @user.finance_today - 1, excluded: true)
    result = Finance::CashFlowForecast.new(user: @user).to_h
    assert_equal 0, result[:history_days]
    refute result[:has_history]
    assert_equal BigDecimal(1000), result[:projected_balance]
  end

  test "historical average uses the latest available data instead of counting a stale gap as zero" do
    travel_to Time.zone.local(2026, 11, 6, 12) do
      transaction("300", @user.finance_today - 400)
      transaction("-100", @user.finance_today - 391)
      transaction("999", @user.finance_today - 600) # older than 90 days before the latest transaction
      result = Finance::CashFlowForecast.new(user: @user, days: 30, engine: "linear").to_h
      assert_equal 10, result[:history_days]
      assert_equal BigDecimal(30), result[:daily_income]
      assert_equal BigDecimal(10), result[:daily_expenses]
      assert_equal BigDecimal(1600), result[:projected_balance]
      assert result[:assumptions].any? { |a| a.include?("latest transaction is on") }
    end
  end

  test "invalid and extreme scenarios return validation errors" do
    [{days: "2.5"}, {days: 0}, {days: 91}, {income_adjustment: "NaN"}, {expense_adjustment: -101}].each do |options|
      assert_raises(Finance::CashFlowForecast::InvalidScenario) { Finance::CashFlowForecast.new(user: @user, **options) }
    end
  end

  test "short history falls back to the straight-line method" do
    transaction("300", @user.finance_today - 9)
    result = Finance::CashFlowForecast.new(user: @user, days: 30).to_h
    assert_equal :linear, result[:method]
    refute result[:points].first.key?(:lower)
  end

  test "enough personal history uses prophet with a likely range" do
    travel_to Time.zone.local(2026, 11, 6, 12) do
      (0..119).each do |offset|
        date = @user.finance_today - offset
        transaction("2000", date) if date.day == 1
        transaction("-#{(date.wday >= 5) ? 90 : 40}", date, category: "Food & dining")
      end
      result = Finance::CashFlowForecast.new(user: @user, days: 30).to_h
      assert_equal :prophet, result[:method]
      assert_equal 31, result[:points].size
      assert_equal @user.finance_today, result[:points].first[:date]
      assert_equal @user.finance_today + 30, result[:points].last[:date]
      assert_equal BigDecimal(1000), result[:points].first[:balance]
      assert result[:points].all? { |pt| pt[:lower] <= pt[:balance] + 0.01 && pt[:balance] <= pt[:upper] + 0.01 }
      assert_operator result[:daily_expenses], :>, 0

      doubled = Finance::CashFlowForecast.new(user: @user, days: 30, expense_adjustment: 100).to_h
      assert_in_delta result[:daily_expenses] * 2, doubled[:daily_expenses], 0.02
    end
  end

  test "FORECAST_ENGINE=linear disables prophet" do
    (0..119).each { |offset| transaction("-10", @user.finance_today - offset, category: "Food & dining") }
    ENV["FORECAST_ENGINE"] = "linear"
    assert_equal :linear, Finance::CashFlowForecast.new(user: @user).to_h[:method]
  ensure
    ENV.delete("FORECAST_ENGINE")
  end

  test "a recurring expense rule projects into the future on top of the linear average" do
    today = @user.finance_today
    checking = Finance::BankAccount.create!(user: @user, manual: true, name: "Checking", account_type: "checking", currency: "USD")
    rule(kind: "expense", amount: "100", account: checking, start_on: today + 5, frequency: "monthly")
    result = Finance::CashFlowForecast.new(user: @user, days: 10, engine: "linear").to_h
    assert_equal BigDecimal(1000), result[:points].find { |p| p[:date] == today + 4 }[:balance]
    assert_equal BigDecimal(900), result[:points].find { |p| p[:date] == today + 5 }[:balance]
    assert_equal BigDecimal(900), result[:points].last[:balance]
    assert result[:assumptions].any? { |a| a.include?("1 upcoming recurring") }
  end

  test "an already-posted occurrence is not double-counted in the projection" do
    today = @user.finance_today
    checking = Finance::BankAccount.create!(user: @user, manual: true, name: "Checking", account_type: "checking", currency: "USD")
    posted = rule(kind: "expense", amount: "100", account: checking, start_on: today, frequency: "monthly")
    Finance::Ledger.new(@user).create(kind: "expense", amount: "100", account_id: checking.id, booked_on: today, description: "Rent",
      actor: "recurring", origin: "recurring", recurring: [posted, today])
    posted.update_columns(next_on: Finance::Domain.next_occurrence(posted.start_on, today, posted.frequency, posted.interval))
    result = Finance::CashFlowForecast.new(user: @user, days: 40, engine: "linear").to_h
    next_month = Finance::Domain.next_occurrence(posted.start_on, today, posted.frequency, posted.interval)
    assert_equal BigDecimal(900), result[:points].find { |p| p[:date] == next_month }[:balance]
    refute_equal BigDecimal(800), result[:points].last[:balance]
  end

  test "a paused rule and a rule ended before its next occurrence are excluded from the projection" do
    today = @user.finance_today
    checking = Finance::BankAccount.create!(user: @user, manual: true, name: "Checking", account_type: "checking", currency: "USD")
    rule(kind: "expense", amount: "50", account: checking, start_on: today + 2, paused: true)
    rule(kind: "expense", amount: "75", account: checking, start_on: today - 30, end_on: today - 1)
    result = Finance::CashFlowForecast.new(user: @user, days: 10, engine: "linear").to_h
    assert_equal BigDecimal(1000), result[:points].last[:balance]
  end

  test "an unknown-amount rule is excluded from the balance, never coerced to zero, and is named in the assumptions" do
    today = @user.finance_today
    checking = Finance::BankAccount.create!(user: @user, manual: true, name: "Checking", account_type: "checking", currency: "USD")
    rule(kind: "expense", amount: nil, account: checking, start_on: today + 1, template: {"amount_kind" => "unknown", "recording_method" => "forecast_only"})
    result = Finance::CashFlowForecast.new(user: @user, days: 10, engine: "linear").to_h
    assert_equal BigDecimal(1000), result[:points].last[:balance]
    assert result[:assumptions].any? { |a| a.include?("1 upcoming recurring") && a.include?("unknown amount") }
  end

  test "a scheduled expense without a conversion quote makes the outlook partial" do
    today = @user.finance_today
    eur = Finance::BankAccount.create!(user: @user, manual: true, name: "FX wallet", account_type: "cash", currency: "EUR")
    rule(kind: "expense", amount: "80", account: eur, start_on: today + 1)
    sheet = Finance::Fx::Snapshot.new(base: "USD", effective_on: today, rates: {"USD" => "1"}, provider: "Test", fetched_at: Time.current.iso8601)
    result = Finance::CashFlowForecast.new(user: @user, days: 10, engine: "linear", fx_snapshot: sheet).to_h(sync_balance: false)
    assert_equal 1, result[:unvalued_recurring_rules]
    assert_includes result[:evidence_warnings], I18n.t("billie.fx.known_only")
  end

  test "a cross-currency recurring rule is converted into the reporting currency" do
    today = @user.finance_today
    eur = Finance::BankAccount.create!(user: @user, manual: true, name: "Euro wallet", account_type: "cash", currency: "EUR")
    Finance::Fx::Store.new.save(
      Finance::Fx::Snapshot.new(base: "USD", effective_on: today, rates: {"USD" => "1", "EUR" => "0.8"}, provider: "Test", fetched_at: Time.current.iso8601),
      synchronized_at: Time.current
    )
    rule(kind: "expense", amount: "80", account: eur, start_on: today + 1)
    result = Finance::CashFlowForecast.new(user: @user, days: 10, engine: "linear").to_h
    assert_equal BigDecimal(900), result[:points].last[:balance] # 80 EUR / 0.8 = 100 USD
  end

  test "a transfer rule has no net effect on the single tracked balance" do
    today = @user.finance_today
    checking = Finance::BankAccount.create!(user: @user, manual: true, name: "Checking", account_type: "checking", currency: "USD")
    savings = Finance::BankAccount.create!(user: @user, manual: true, name: "Savings", account_type: "savings", currency: "USD")
    rule(kind: "transfer", amount: "200", account: checking, to_account: savings, start_on: today + 1)
    result = Finance::CashFlowForecast.new(user: @user, days: 10, engine: "linear").to_h
    assert_equal BigDecimal(1000), result[:points].last[:balance]
  end

  # Data Loop B evidence (Finance::ForecastAssumptionBuilder turns these into confirmable rows).
  test "a future recurring occurrence is exposed in recurring_occurrences for Data Loop B" do
    today = @user.finance_today
    checking = Finance::BankAccount.create!(user: @user, manual: true, name: "Checking", account_type: "checking", currency: "USD")
    created = rule(kind: "expense", amount: "100", account: checking, start_on: today + 5, frequency: "monthly")
    result = Finance::CashFlowForecast.new(user: @user, days: 10, engine: "linear").to_h
    occurrence = result[:recurring_occurrences].find { |o| o[:rule_id] == created.id }
    refute_nil occurrence
    assert_equal today + 5, occurrence[:date]
    assert_equal BigDecimal(-100), occurrence[:amount]
  end

  # Data Loop B / Receivables<->Forecast seam (DEMO_MASTER.md contract with claude-1c18f921): opt-in
  # only, so every other caller of Finance::CashFlowForecast is unaffected.
  test "fold_expected_collections is opt-in and adds probability-weighted expected collections" do
    customer = Finance::ReceivableCustomer.create!(user: @user, name: "Acme")
    3.times do
      paid = Finance::ReceivableInvoice.create!(user: @user, customer: customer, amount: 100, currency: "USD",
        issued_on: @user.finance_today - 90, due_on: @user.finance_today - 60)
      paid.record_payment!(amount: paid.amount, received_on: paid.due_on)
    end
    open_invoice = Finance::ReceivableInvoice.create!(user: @user, customer: customer, amount: 500, currency: "USD",
      issued_on: @user.finance_today - 30, due_on: @user.finance_today + 5)

    without_fold = Finance::CashFlowForecast.new(user: @user, days: 10, engine: "linear").to_h
    assert_empty without_fold[:expected_collections]

    with_fold = Finance::CashFlowForecast.new(user: @user, days: 10, engine: "linear", fold_expected_collections: true).to_h
    entry = with_fold[:expected_collections].find { |e| e[:invoice_id] == open_invoice.id }
    refute_nil entry
    refute_equal without_fold[:projected_balance], with_fold[:projected_balance]
    assert with_fold[:assumptions].any? { |a| a.include?("expected receivable collection") }
  end

  # Data Loop D consumption: a subsequent forecast actually changes once a bias is learned (see
  # test/services/finance/forecast_patterns_test.rb and the full end-to-end demonstration in
  # test/integration/finance_forecast_learning_loop_test.rb).
  test "an active learned daily bias changes the projected balance and is disclosed in assumptions" do
    3.times do |i|
      generated_on = @user.finance_today - 40 - i
      snapshot = Finance::ForecastSnapshot.create!(user: @user, generated_at: generated_on.to_time, generated_on: generated_on,
        days: 30, requested_engine: "linear", method: "linear", currency: "USD", starting_balance: "1000",
        balance_available: true, balance_complete: true, has_history: true, data_readiness: "ready")
      Finance::ForecastOutcome.create!(user: @user, forecast_snapshot: snapshot, state: "verified", evaluated_at: Time.current,
        coverage_through: generated_on + 30, horizon_days: 30, currency: "USD", predicted_inflows: "600",
        predicted_outflows: "450", predicted_net_cash_flow: "150", actual_inflows: "600", actual_outflows: "450",
        actual_net_cash_flow: "150", predicted_ending_balance: "1150", actual_ending_balance: "1450", balance_error: "300")
    end
    Finance::ForecastPatterns.promote!(@user)

    result = Finance::CashFlowForecast.new(user: @user, days: 10, engine: "linear").to_h
    assert_equal BigDecimal(10), result[:learned_daily_bias]
    # day 0 is the known starting balance (unadjusted); day 10 carries 10 days of the +10/day bias.
    assert_equal BigDecimal(1000), result[:points].first[:balance]
    assert_equal BigDecimal(1100), result[:points].last[:balance]
    assert result[:assumptions].any? { |a| a.include?("learned adjustment") }
  end

  private

  def rule(kind:, amount:, account:, start_on:, frequency: "monthly", interval: 1, end_on: nil, to_account: nil, paused: false, template: {})
    Finance::RecurringRule.create!(user: @user, name: "R", frequency: frequency, interval: interval, start_on: start_on, end_on: end_on, paused: paused,
      template: {"kind" => kind, "amount" => amount, "account_id" => account.id.to_s, "to_account_id" => to_account&.id&.to_s}.merge(template))
  end

  def transaction(amount, date, category: "Income", excluded: false)
    Finance::Transaction.create!(user: @user, statement: @statement, booked_on: date,
      description: "Test", amount: amount, category: category, excluded: excluded)
  end
end
