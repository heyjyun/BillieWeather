require "test_helper"

class Ai::MonthlyComparisonCompletenessTest < ActiveSupport::TestCase
  test "monthly comparison disappears with an unpriced foreign expense and returns with booking-date evidence" do
    user = create(:onboarded_user, email: "monthly-comparison-#{SecureRandom.uuid}@example.com", usage_region: "US")
    executor = Finance::SmartCommand::Executor.new(user: user, urls: {}, money: ->(amount) { amount.to_s },
      category_label: ->(name) { name })
    tools = Ai::Tools.new(user: user, executor: executor, read_only: true)
    usd, eur = %w[USD EUR].map do |currency|
      user.finance_bank_accounts.create!(manual: true, name: currency, account_type: "checking", currency: currency)
    end
    booked_on = Date.new(1999, 2, 3)
    add_expense(user, usd, booked_on, "-10.01")
    assert_equal 0, summary_data(tools).fetch(:missing_valuations)
    assert_equal "10.01", tools.monthly_summary.fetch(:monthly).sole.fetch(:expenses)

    add_expense(user, eur, booked_on, "-8.00")
    save_quote(booked_on.next_day, "0.1")
    assert_equal 1, summary_data(tools).fetch(:missing_valuations)
    assert_nil tools.monthly_summary, "a prior complete table must not survive missing FX evidence"

    save_quote(booked_on, "0.8")
    assert_equal 0, summary_data(tools).fetch(:missing_valuations)
    table = tools.monthly_summary
    assert_equal "USD", table.fetch(:currency)
    assert_equal ["1999-02-01", "0.00", "20.01"], table.fetch(:monthly).sole.values_at(:month, :income, :expenses)
  end

  private

  def summary_data(tools) = tools.call(Ai::Tools::SUMMARY_TOOL, {}).fetch(:data)

  def add_expense(user, account, date, amount)
    user.finance_transactions.create!(bank_account: account, booked_on: date, amount: amount, kind: "expense", entry_origin: "manual",
      description: "Synthetic supplies", category: Finance::Transaction::UNCATEGORIZED, category_source: "user")
  end

  def save_quote(date, eur_per_usd)
    fetched = Time.utc(date.year, date.month, date.day, 18)
    quote = Finance::Fx::Snapshot.new(base: "USD", rates: {"USD" => "1", "EUR" => eur_per_usd},
      effective_on: date, provider: "Test", fetched_at: fetched.iso8601)
    Finance::Fx::Store.new.save(quote, synchronized_at: fetched)
  end
end
