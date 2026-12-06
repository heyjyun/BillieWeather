require "test_helper"

# Part A (BAIE learning loop): Finance::Receivables::LearnedAdjustments is the receivables-specific
# consumer of objectively observed payment outcomes (never subjective Finance::ReceivablePredictionFeedback)
# that feeds a validated, customer-specific adjustment back into a SUBSEQUENT prediction for that same
# customer. Every invoice/payment/promise below is synthetic fixture data created for this test only --
# nothing here is a real customer or a real-world calibration result.
#
# @today is a fixed point safely in the past relative to the real clock, so `LearnedAdjustments.for`'s
# default `as_of: customer.user.finance_today` (the real "now") always sees these events as already
# having happened -- only the fixture creation steps need `travel_to` (one at a time, never nested),
# to keep `promise_recorded_on`/Date.current-based logic internally consistent with each other.
class FinanceReceivablesLearnedAdjustmentsTest < ActiveSupport::TestCase
  setup do
    @user = create(:user)
    @customer = Finance::ReceivableCustomer.create!(user: @user, name: "Synthetic Reliability Co")
    @today = Date.new(2026, 11, 30)
  end

  def invoice(user: @user, customer: @customer, amount: "500.00", due_on: @today - 20)
    Finance::ReceivableInvoice.create!(user: user, customer: customer, amount: amount, currency: "USD",
      issued_on: due_on - 30, due_on: due_on)
  end

  # Promise recorded 10 days before @today, due 5 days before @today, paid either on time (7 days
  # before @today) or late (3 days before @today, i.e. 2 days after the promised date) -- both well
  # before @today itself, and well before the real wall clock.
  def promise_and_fulfill!(user: @user, customer: @customer, amount: "500.00", late: false)
    record = invoice(user: user, customer: customer, amount: amount)
    travel_to(@today - 10) { record.record_payment_promise!(on: @today - 5, amount: amount) }
    travel_to(@today - (late ? 3 : 7)) { record.record_payment!(amount: amount, received_on: late ? @today - 3 : @today - 7) }
    record
  end

  def promise_and_miss!(customer:, amount: "500.00")
    record = invoice(customer: customer, amount: amount)
    travel_to(@today - 10) { record.record_payment_promise!(on: @today - 5, amount: amount) }
    travel_to(@today - 4) { record.payment_promise_missed! }
    record
  end

  test "with fewer than two independent invoices of promise evidence, it honestly reports insufficient_data -- never a fabricated delta" do
    result = Finance::Receivables::LearnedAdjustments.for(@customer)
    assert_equal "insufficient_data", result[:status]
    assert_nil result[:logit_delta]
    assert_equal 0, result[:evidence_count]

    promise_and_fulfill!
    result = Finance::Receivables::LearnedAdjustments.for(@customer)
    assert_equal "insufficient_data", result[:status], "one invoice of evidence must still not be enough to learn anything"
    assert_nil result[:logit_delta]
  end

  test "a reliable customer's validated evidence produces a positive, capped delta; an unreliable one's a negative delta" do
    3.times { promise_and_fulfill! }
    reliable = Finance::Receivables::LearnedAdjustments.for(@customer)
    assert_equal "learned", reliable[:status]
    assert_equal 3, reliable[:evidence_count]
    assert_operator reliable[:logit_delta], :>, 0
    assert_operator reliable[:logit_delta], :<=, Finance::Receivables::LearnedAdjustments::MAX_LOGIT_DELTA

    unreliable_customer = Finance::ReceivableCustomer.create!(user: @user, name: "Synthetic Unreliable Co")
    2.times { promise_and_miss!(customer: unreliable_customer) }
    unreliable = Finance::Receivables::LearnedAdjustments.for(unreliable_customer)
    assert_equal "learned", unreliable[:status]
    assert_operator unreliable[:logit_delta], :<, 0
  end

  test "a late-but-fulfilled promise counts as weaker positive evidence than an on-time one" do
    2.times { promise_and_fulfill!(late: true) }
    late_only = Finance::Receivables::LearnedAdjustments.for(@customer)

    on_time_customer = Finance::ReceivableCustomer.create!(user: @user, name: "Synthetic On-Time Co")
    2.times { promise_and_fulfill!(customer: on_time_customer, late: false) }
    on_time = Finance::Receivables::LearnedAdjustments.for(on_time_customer)

    assert_operator late_only[:logit_delta], :<, on_time[:logit_delta]
  end

  # The core Part A requirement: validated knowledge must demonstrably change a SUBSEQUENT prediction
  # for the same customer. Everything here is synthetic, deterministic fixture data -- this test
  # demonstrates the mechanism exists and works; it is not a measurement of real-world forecasting
  # improvement, and must never be reported as one.
  test "before/after: a customer's validated promise-keeping history changes the prediction for a LATER invoice of theirs" do
    3.times { |i|
      paid = invoice(due_on: @today - 250 + i * 20)
      paid.record_payment!(amount: paid.amount, received_on: paid.due_on + 2)
    }

    later_invoice_before = invoice(amount: "300.00", due_on: @today + 10)
    history = Finance::Receivables::History.new(@customer.invoices.includes(:payments).to_a, as_of: @today)
    features_before = Finance::Receivables::Features.extract(later_invoice_before, history: history, as_of: @today)
    score_before = Finance::Receivables::Scorers::Baseline.new.score(features_before)
    assert_nil features_before[:learned_promise_reliability_logit_delta], "no learned evidence yet"

    3.times { promise_and_fulfill! }

    later_invoice_after = invoice(amount: "300.00", due_on: @today + 10)
    history_after = Finance::Receivables::History.new(@customer.invoices.includes(:payments).to_a, as_of: @today)
    features_after = Finance::Receivables::Features.extract(later_invoice_after, history: history_after, as_of: @today)
    score_after = Finance::Receivables::Scorers::Baseline.new.score(features_after)

    refute_nil features_after[:learned_promise_reliability_logit_delta]
    assert_operator score_after.eventual_probability, :>, score_before.eventual_probability,
      "validated promise-keeping evidence for this customer must raise a later prediction's eventual collection probability"
    learned_factor = score_after.contributions.find { |factor| factor[:factor] == "learned_promise_reliability" }
    refute_nil learned_factor
    assert_operator learned_factor[:effect], :>, 0
  end

  test "another user's customer never contributes evidence" do
    other = create(:user)
    other_customer = Finance::ReceivableCustomer.create!(user: other, name: "Synthetic Reliability Co")
    3.times { promise_and_fulfill!(user: other, customer: other_customer) }
    result = Finance::Receivables::LearnedAdjustments.for(@customer)
    assert_equal "insufficient_data", result[:status]
    assert_equal 0, result[:evidence_count]
  end
end
