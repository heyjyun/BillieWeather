require "test_helper"
require "stringio"

# Receipt followed by the bank statement: one counted row, the receipt's original preserved on it.
class FinanceMultiCurrencyReceiptSettlementTest < ActiveSupport::TestCase
  LINES = ["WHOLE FOODS MARKET", "2525 Lamar Blvd", "Austin, TX 78705", "11/16/2026 6:42 PM", "ORGANIC BANANAS 1.98", "SUBTOTAL 44.94", "TAX 3.66",
    "TOTAL 48.60", "VISA **** 4821 48.60", "TRANS# 004512"].freeze

  setup do
    @user = create(:onboarded_user, usage_region: "US")
    Finance::Profile.find_or_create_by!(user_id: @user.id) { |p| p.currency = "USD" }
    Finance::Profile.where(user_id: @user.id).update_all(currency: "USD")
  end

  test "the bank row stays the confirmed posting and carries the receipt as its original" do
    receipt = Finance::ReceiptIngestion.call(user: @user, source: "app", lines: LINES.map { |t| {text: t, confidence: 0.95} }).receipt
    Finance::ReceiptReconciler.new(@user).record!(receipt)
    stream = StringIO.new("Date,Description,Amount\n2026-11-16,WHOLEFDS MKT #10234 AUSTIN TX,-48.60\n")
    stream.define_singleton_method(:original_filename) { "bank.csv" }
    Finance::StatementImporter.new(user: @user, file: stream, currency: "USD").call
    bank = @user.finance_transactions.find_by!(entry_origin: "import")
    assert_equal "matched", receipt.reload.status
    r = bank.reload.resolved_amounts
    assert_equal({amount: "-48.60", currency: "USD", basis: "original"}, r[:original])
    assert_equal({amount: "-48.60", currency: "USD"}, r[:confirmed])
    assert_equal 1, Finance::Transaction.included.where(user_id: @user.id, kind: "expense").count
    assert_equal 0, Finance::Settlement.where(user_id: @user.id).count, "the receipt workflow needs no separate settlement row"
  end
end
