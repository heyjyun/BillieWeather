require "test_helper"

class FinanceReceivablesBacktestTest < ActiveSupport::TestCase
  setup do
    @user = create(:user)
    Finance::Profile.create!(user: @user, currency: "USD")
    @today = Date.new(2026, 11, 30)
    @customer = Finance::ReceivableCustomer.create!(user: @user, name: "Backtest Synthetic")
  end

  def paid(due, late)
    invoice = Finance::ReceivableInvoice.create!(user: @user, customer: @customer, amount: 100, currency: "USD", issued_on: due - 30, due_on: due)
    invoice.record_payment!(amount: 100, received_on: due + late)
  end

  test "reports insufficient data instead of metrics when too few labeled outcomes exist" do
    6.times { |i| paid(@today - 400 + i * 40, 10) }
    result = Finance::Receivables::Backtest.new(user: @user, today: @today).call
    assert_equal "insufficient_data", result[:status]
    assert_operator result[:labeled_outcomes], :<, Finance::Receivables::Backtest::MIN_LABELED
    assert_nil result[:brier_score]
  end

  test "reports metrics only once enough labeled outcomes exist" do
    40.times { |i| paid(@today - 700 + i * 12, 20) }
    result = Finance::Receivables::Backtest.new(user: @user, today: @today).call
    if result[:labeled_outcomes] >= Finance::Receivables::Backtest::MIN_LABELED
      assert_equal "ok", result[:status]
      assert_kind_of Float, result[:brier_score]
    else
      assert_equal "insufficient_data", result[:status]
    end
  end

  test "the scorer registry has exactly the uncalibrated baseline" do
    scorer = Finance::Receivables::Scorers.fetch
    assert_equal "baseline-heuristic-v1", scorer.name
    refute scorer.calibrated?
    assert_raises(ArgumentError) { Finance::Receivables::Scorers.fetch("trained-v9") }
  end
end
