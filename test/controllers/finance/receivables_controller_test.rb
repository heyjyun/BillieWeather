require "test_helper"

# Audit fix (item 4): prediction feedback must reference the exact prediction snapshot shown to the
# person, never a stale one. Finance::Receivables::Analysis attaches the most recently PERSISTED
# snapshot id to each invoice row, but the probabilities actually rendered are always freshly
# recomputed; without ensuring today's snapshot exists first, that id could point at an earlier
# day's numbers that no longer match the screen.
class Finance::ReceivablesControllerTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include BillieModules::SignInWithFullSidebar

  setup do
    @user = create(:onboarded_user, usage_region: "US")
    @customer = Finance::ReceivableCustomer.create!(user: @user, name: "Acme Synthetic")
    3.times do |i|
      record = Finance::ReceivableInvoice.create!(user: @user, customer: @customer, amount: "100.00", currency: "USD",
        issued_on: Date.current - 300 + i * 30, due_on: Date.current - 270 + i * 30)
      record.record_payment!(amount: "100.00", received_on: record.due_on)
    end
    @invoice = Finance::ReceivableInvoice.create!(user: @user, customer: @customer, amount: "250.00", currency: "USD",
      issued_on: Date.current - 20, due_on: Date.current - 5)
    sign_in @user
  end

  test "visiting the page ensures today's prediction snapshot exists, so the attached id is never stale" do
    assert_equal 0, Finance::ReceivablePredictionSnapshot.for_user(@user).count
    get finance_receivables_path
    assert_response :success
    snapshot = Finance::ReceivablePredictionSnapshot.for_user(@user).find_by(invoice: @invoice)
    refute_nil snapshot, "visiting the Receivables page must persist today's snapshot, not leave it to the daily sweep alone"
    assert_equal @user.finance_today, snapshot.generated_on
  end

  test "a yesterday-only snapshot is not left stale when the page is visited today" do
    yesterday = @user.finance_today - 1
    stale = Finance::ReceivablePredictionSnapshot.create!(user: @user, invoice: @invoice, customer: @customer,
      generated_at: yesterday.to_time, generated_on: yesterday, outstanding_amount: @invoice.amount, currency: "USD",
      due_on: @invoice.due_on, features_version: "receivables-features-v1", scorer_version: "baseline-heuristic-v1",
      probability_30: "0.3", probability_60: "0.3", probability_90: "0.3", risk_level: "high", risk_basis: "model", confidence: "low")
    get finance_receivables_path
    assert_response :success
    # No rails-controller-testing gem here, so recompute the same Analysis the controller just
    # ensured a fresh snapshot for, instead of reaching into the controller's own instance variable.
    row = Finance::Receivables::Analysis.new(user: @user).to_h[:invoices].find { |item| item[:id] == @invoice.id }
    refute_equal stale.id, row[:prediction_snapshot_id], "the id attached to the page must be today's snapshot, not yesterday's stale one"
    todays = Finance::ReceivablePredictionSnapshot.for_user(@user).find_by(invoice: @invoice, generated_on: @user.finance_today)
    assert_equal todays.id, row[:prediction_snapshot_id]
  end
end
