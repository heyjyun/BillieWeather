require "test_helper"

# Finance::Receivables::Analysis preloads invoices and promise-outcome events once and hands them to
# LearnedAdjustments, Features and CustomerProfile (instead of one query set per customer and per
# open invoice). These tests pin that the preloaded path gives exactly what each service computes on
# its own, never mixes in another person's rows, and stays at a fixed number of queries as customers
# are added. Synthetic fixture data only.
class FinanceReceivablesAnalysisBatchingTest < ActiveSupport::TestCase
  setup do
    @today = Date.new(2026, 11, 30)
    @user = create(:user)
    @reliable = Finance::ReceivableCustomer.create!(user: @user, name: "Synthetic Reliable Co")
    @unreliable = Finance::ReceivableCustomer.create!(user: @user, name: "Synthetic Unreliable Co")
  end

  def invoice(customer:, user: @user, amount: "500.00", due_on: @today - 20, issued_on: nil)
    Finance::ReceivableInvoice.create!(user: user, customer: customer, amount: amount, currency: "USD",
      issued_on: issued_on || due_on - 30, due_on: due_on)
  end

  def promise!(customer:, user: @user, kept: true)
    record = invoice(customer: customer, user: user)
    travel_to(@today - 10) { record.record_payment_promise!(on: @today - 5, amount: "500.00") }
    if kept
      travel_to(@today - 7) { record.record_payment!(amount: "500.00", received_on: @today - 7) }
    else
      travel_to(@today - 4) { record.payment_promise_missed! }
    end
    record
  end

  def seed!
    3.times { promise!(customer: @reliable) }
    promise!(customer: @unreliable, kept: true)
    2.times { promise!(customer: @unreliable, kept: false) }
    invoice(customer: @reliable, due_on: @today + 20)
    invoice(customer: @unreliable, due_on: @today - 40)
    # Issued after as_of: outside the analysis, but part of the customer's own profile.
    invoice(customer: @reliable, issued_on: @today + 3, due_on: @today + 33)
  end

  test "customer intelligence and learned adjustments match each service computed on its own" do
    seed!
    other = create(:user)
    stranger = Finance::ReceivableCustomer.create!(user: other, name: "Synthetic Stranger Co")
    3.times { promise!(customer: stranger, user: other, kept: false) }

    analysis = Finance::Receivables::Analysis.new(user: @user, as_of: @today)
    customers = analysis.to_h[:customers].index_by { |row| row[:id] }
    assert_equal [@reliable.id, @unreliable.id].sort, customers.keys.sort

    [@reliable, @unreliable].each do |customer|
      alone = Finance::Receivables::CustomerProfile.for(customer.reload, as_of: @today)
      assert_equal alone.slice(:promise_fulfillment_rate, :write_off_rate, :recent_behavior, :observations), customers[customer.id][:intelligence]
    end
    assert_equal 1.0, customers[@reliable.id][:intelligence][:promise_fulfillment_rate]
    assert_in_delta 1 / 3.0, customers[@unreliable.id][:intelligence][:promise_fulfillment_rate], 0.0001

    analysis.scored_rows.select { |row| row[:open] }.each do |row|
      learned = Finance::Receivables::LearnedAdjustments.for(row[:invoice].customer, as_of: @today)
      history = Finance::Receivables::History.new(Finance::ReceivableInvoice.where(user: @user, customer_id: row[:invoice].customer_id, issued_on: ..@today).includes(:payments).to_a, as_of: @today)
      expected = Finance::Receivables::Features.extract(row[:invoice], history: history, as_of: @today, learned: learned)
      assert_equal expected.to_h, row[:json][:features]
      assert_equal expected.to_h, Finance::Receivables::Features.extract(row[:invoice], history: history, as_of: @today).to_h
    end

    events = Finance::Receivables::LearnedAdjustments.promise_events_by_customer(user_id: @user.id, as_of: @today)
    assert_equal [@reliable.id, @unreliable.id].sort, events.keys.sort
    assert events.values.flatten.all? { |event| event.user_id == @user.id }
  end

  test "the number of queries does not grow with the number of customers" do
    seed!
    @user.finance_profile # loaded once per user object, not per analysis
    baseline = count_queries { Finance::Receivables::Analysis.new(user: @user, as_of: @today).to_h }
    4.times do |n|
      customer = Finance::ReceivableCustomer.create!(user: @user, name: "Synthetic Extra #{n}")
      promise!(customer: customer)
      invoice(customer: customer, due_on: @today + 10)
    end
    assert_equal baseline, count_queries { Finance::Receivables::Analysis.new(user: @user, as_of: @today).to_h }
  end

  def count_queries(&block)
    count = 0
    counter = ->(*, payload) { count += 1 unless payload[:cached] || payload[:name].in?(%w[SCHEMA TRANSACTION]) }
    ActiveRecord::Base.uncached { ActiveSupport::Notifications.subscribed(counter, "sql.active_record", &block) }
    count
  end
end
