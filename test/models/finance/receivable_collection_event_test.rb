require "test_helper"

class FinanceReceivableCollectionEventTest < ActiveSupport::TestCase
  setup do
    @user = create(:user)
    @customer = Finance::ReceivableCustomer.create!(user: @user, name: "Synthetic Client")
    @invoice = Finance::ReceivableInvoice.create!(user: @user, customer: @customer, amount: "100.00", currency: "USD",
      issued_on: Date.new(2026, 10, 1), due_on: Date.new(2026, 10, 31))
  end

  test "record! stamps user, customer and effective_on from the invoice and occurred_at by default" do
    # effective_on is the person's own day at occurred_at (PWA-039), not the UTC date.
    @user.update!(time_zone: "Central Time (US & Canada)")
    event = Finance::ReceivableCollectionEvent.record!(@invoice.reload, "recommendation_viewed", occurred_at: Time.utc(2026, 11, 10, 3, 0))
    assert_equal @user.id, event.user_id
    assert_equal @customer.id, event.customer_id
    assert_equal Date.new(2026, 11, 9), event.effective_on
    assert_equal "user", event.source
  end

  test "unknown kinds and sources are rejected" do
    assert_raises(ActiveRecord::RecordInvalid) { Finance::ReceivableCollectionEvent.record!(@invoice, "made_up_kind") }
    assert_raises(ActiveRecord::RecordInvalid) { Finance::ReceivableCollectionEvent.record!(@invoice, "recommendation_viewed", source: "bot") }
  end

  test "an idempotency key prevents a duplicate event and returns the original instead" do
    first = Finance::ReceivableCollectionEvent.record!(@invoice, "collection_action_executed", idempotency_key: "draft-123")
    second = Finance::ReceivableCollectionEvent.record!(@invoice, "collection_action_executed", idempotency_key: "draft-123")
    assert_equal first.id, second.id
    assert_equal 1, Finance::ReceivableCollectionEvent.where(idempotency_key: "draft-123").count
  end

  test "neutral? is true only for kinds that must never be read as a correctness or effectiveness signal" do
    assert Finance::ReceivableCollectionEvent.record!(@invoice, "recommendation_dismissed").neutral?
    refute Finance::ReceivableCollectionEvent.record!(@invoice, "recommendation_accepted").neutral?
  end

  test "cannot reference another owner's invoice" do
    other = create(:user)
    event = Finance::ReceivableCollectionEvent.new(user: other, invoice: @invoice, customer: @customer, kind: "recommendation_viewed",
      occurred_at: Time.current, effective_on: Date.current)
    refute event.valid?
  end

  test "a confirming outcome feeds the BAIE learning worker as a confirmation, a correcting one as a correction" do
    assert_difference -> { Finance::LearningEvent.where(kind: "user_review").count } => 1 do
      Finance::ReceivableCollectionEvent.record!(@invoice, "payment_match_confirmed")
    end
    assert_difference -> { Finance::LearningEvent.where(kind: "correction").count } => 1 do
      Finance::ReceivableCollectionEvent.record!(@invoice, "payment_promise_missed")
    end
  end

  test "a neutral or purely informational outcome sends no learning signal" do
    assert_no_difference -> { Finance::LearningEvent.count } do
      Finance::ReceivableCollectionEvent.record!(@invoice, "recommendation_dismissed")
      Finance::ReceivableCollectionEvent.record!(@invoice, "full_payment_recorded")
    end
  end
end
