require "test_helper"

# The automatic receipt ↔ bank-entry link rests on the receipt's own arithmetic (Finance::ReceiptValidator
# through Receipt#confident?), never on engine confidence alone: a confidently read receipt whose amounts do
# not reconcile is only suggested, and a person decides. Synthetic data only.
class Finance::ReceiptAutolinkGateTest < ActiveSupport::TestCase
  setup do
    @user = create(:onboarded_user, usage_region: "US")
    Finance::Profile.find_or_create_by!(user_id: @user.id) { |profile| profile.currency = "USD" }
    Finance::Profile.where(user_id: @user.id).update_all(currency: "USD")
  end

  HEADER = ["CORNER BISTRO", "12 Main St", "11/16/2026 7:10 PM"].freeze
  FOOTER = ["VISA **** 4821", "TRANS# 004512"].freeze

  def capture(body, confidence: 0.99)
    lines = (HEADER + body + FOOTER).map { |text| {text: text, confidence: confidence} }
    Finance::ReceiptIngestion.call(user: @user, source: "app", lines: lines).receipt
  end

  def bank_row(amount)
    body = "Date,Description,Amount\n2026-11-16,CORNER BISTRO #22,#{amount}\n"
    stream = StringIO.new(body)
    stream.define_singleton_method(:original_filename) { "bank-#{SecureRandom.hex(4)}.csv" }
    Finance::StatementImporter.new(user: @user, file: stream, currency: "USD").call
  end

  test "a receipt whose amounts reconcile is linked automatically (unchanged behaviour)" do
    bank_row("-43.60")
    receipt = capture(["PASTA 40.00", "SUBTOTAL 40.00", "TAX 3.60", "TOTAL 43.60"])
    assert receipt.reconciles?
    assert receipt.confident?
    assert_equal ["exact", "auto"], receipt.confirmed_matches.first.values_at(:level, :decided_by)
  end

  test "unscored text retains the amounts for review without confirming a bank match" do
    bank_row("-43.60")
    text = (HEADER + ["SUBTOTAL 40.00", "TAX 3.60", "TOTAL 43.60"] + FOOTER).join("\n")
    receipt = Finance::ReceiptIngestion.call(user: @user, source: "app", text: text).receipt
    assert_equal BigDecimal("43.60"), receipt.total
    assert receipt.reconciles?
    refute receipt.confident?
    assert_empty receipt.confirmed_matches
  end

  test "persisted unscored text with a legacy high score waits for personal confirmation" do
    receipt = capture(["SUBTOTAL 40.00", "TAX 3.60", "TOTAL 43.60"])
    receipt.update!(extraction_engine: "pdf-text")
    refute receipt.confident?
    receipt.update!(confirmed_fields: %w[merchant_name purchased_on total])
    assert receipt.confident?
  end

  test "read with full confidence but the tip is not in the total: suggested only, until a person confirms" do
    bank_row("-43.60")
    before = Finance::Transaction.where(user_id: @user.id).count
    receipt = capture(["PASTA 40.00", "SUBTOTAL 40.00", "TAX 3.60", "TIP 5.00", "TOTAL 43.60"])
    # The parser accepts this layout (a total printed before the tip) and every confidence is 0.99…
    assert_empty Finance::ReceiptParser::BLOCKING_ISSUES & Array(receipt.issues)
    assert_operator receipt.extraction.dig("fields", "total", "confidence"), :>=, Finance::ReceiptParser::CONFIDENT
    # …but 40.00 + 3.60 + 5.00 is not 43.60, so nothing is linked without a person.
    assert_equal false, receipt.financial_checks.dig("arithmetic", "balanced")
    refute receipt.reconciles?
    refute receipt.confident?
    assert_empty receipt.confirmed_matches
    assert_equal before, Finance::Transaction.where(user_id: @user.id).count
    suggestion = receipt.suggested_matches.first
    assert suggestion, "the bank row is offered as a suggestion"
    Finance::ReceiptReconciler.new(@user).confirm(suggestion)
    assert_equal "user", receipt.reload.confirmed_matches.first.decided_by
  end

  test "a person's confirmation of merchant, date and total does not hide amounts that do not add up" do
    receipt = capture(["PASTA 40.00", "SUBTOTAL 40.00", "TAX 3.60", "TOTAL 43.60"])
    receipt.update!(confirmed_fields: %w[merchant_name purchased_on total], total: BigDecimal("44.60"))
    assert receipt.reviewed?
    refute receipt.confident?
  end

  test "a tax-inclusive receipt reconciles: the tax is not added twice" do
    receipt = capture(["PASTA 43.60", "SUBTOTAL 43.60", "TAX 3.60 included", "TOTAL 43.60"])
    assert_equal true, receipt.extraction["taxIncluded"]
    assert receipt.reconciles?
  end

  test "a receipt without a subtotal has nothing to contradict and is judged as before" do
    bank_row("-43.60")
    receipt = capture(["PASTA 43.60", "TOTAL 43.60"])
    assert receipt.reconciles?
    assert_equal "auto", receipt.confirmed_matches.first&.decided_by
  end
end
