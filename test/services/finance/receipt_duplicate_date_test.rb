require "test_helper"

# PWA-099: a receipt number proves a copy only together with the day. Counters and terminals reuse order
# and ticket numbers, so the same number at the same merchant for the same amount a week later is a new
# purchase: it must not be set aside as a duplicate (and kept out of bank matching) without a person.
# Synthetic data only.
class Finance::ReceiptDuplicateDateTest < ActiveSupport::TestCase
  setup do
    @user = create(:onboarded_user, usage_region: "US")
    Finance::Profile.find_or_create_by!(user_id: @user.id) { |profile| profile.currency = "USD" }
    Finance::Profile.where(user_id: @user.id).update_all(currency: "USD")
  end

  def capture(date, number: "1042", total: "5.75")
    lines = ["BLUE BOTTLE COFFEE", "Order ##{number}", "Date: #{date} 09:15", "Latte 5.75", "Total #{total}"]
    Finance::ReceiptIngestion.call(user: @user, source: "app", lines: lines.map { |text| {text: text, confidence: 0.99} }).receipt
  end

  test "the same order number a week later is not silently a duplicate" do
    first = capture("2026-11-16")
    assert_equal "1042", first.receipt_number
    second = capture("2026-11-23")
    assert_equal "possible_duplicate", second.status, "a person decides; before the repair this was 'duplicate'"
    assert_equal first.id, second.duplicate_of_id
    Finance::ReceiptReconciler.new(@user).not_duplicate(second)
    refute_includes %w[duplicate possible_duplicate], second.reload.status
    assert_nil second.duplicate_of_id
  end

  test "the same number on the same day is still the same receipt" do
    first = capture("2026-11-16")
    copy = capture("2026-11-16")
    assert_equal "duplicate", copy.status
    assert_equal first.id, copy.duplicate_of_id
  end

  test "matcher: the day decides between same_receipt and possible" do
    existing = [{id: 7, amount_minor: 575, date: "2026-11-16", merchant: "Blue Bottle", receipt_number: "1042"}]
    incoming = {id: "incoming", amount_minor: 575, merchant: "Blue Bottle", receipt_number: "1042"}
    assert_equal({kind: "same_receipt", of: 7}, Finance::ReceiptMatcher.duplicate(incoming.merge(date: "2026-11-17"), existing))
    assert_equal({kind: "possible", of: 7}, Finance::ReceiptMatcher.duplicate(incoming.merge(date: "2026-11-18"), existing))
    assert_equal({kind: "possible", of: 7}, Finance::ReceiptMatcher.duplicate(incoming.merge(date: nil), existing))
    assert_nil Finance::ReceiptMatcher.duplicate(incoming.merge(date: "2026-11-16", receipt_number: "1043"), existing)
  end
end
