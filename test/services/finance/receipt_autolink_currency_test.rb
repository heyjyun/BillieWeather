require "test_helper"

# PWA-101, end to end: the automatic receipt ↔ bank-entry link needs a currency the receipt's own text does not contradict.
class Finance::ReceiptAutolinkCurrencyTest < ActiveSupport::TestCase
  def user_with_book(currency)
    user = create(:onboarded_user, usage_region: "US")
    Finance::Profile.find_or_create_by!(user_id: user.id) { |profile| profile.currency = currency }
    Finance::Profile.where(user_id: user.id).update_all(currency: currency)
    user
  end

  def capture(user, body)
    lines = (["CORNER BISTRO", "12 Main St", "11/16/2026 7:10 PM"] + body + ["VISA **** 4821"]).map { |text| {text: text, confidence: 0.99} }
    Finance::ReceiptIngestion.call(user: user, source: "app", lines: lines).receipt
  end

  def bank_row(user, currency)
    stream = StringIO.new("Date,Description,Amount\n2026-11-16,CORNER BISTRO #22,-43.60\n")
    stream.define_singleton_method(:original_filename) { "bank-#{SecureRandom.hex(4)}.csv" }
    Finance::StatementImporter.new(user: user, file: stream, currency: currency).call
  end

  test "a $ receipt in a CNY book is only suggested for the CNY bank row of the same number" do
    user = user_with_book("CNY")
    bank_row(user, "CNY")
    receipt = capture(user, ["PASTA $43.60", "TOTAL $43.60"])
    assert receipt.confident?
    refute receipt.currency_trusted?
    assert_empty receipt.confirmed_matches, "nothing is linked without a person"
    suggestion = receipt.suggested_matches.first
    assert suggestion, "the bank row is still offered"
    Finance::ReceiptReconciler.new(user).confirm(suggestion)
    assert_equal "user", receipt.reload.confirmed_matches.first.decided_by
  end

  test "a $ receipt in a USD book and a plain receipt in a CNY book are linked automatically as before" do
    usd = user_with_book("USD")
    bank_row(usd, "USD")
    assert_equal "auto", capture(usd, ["PASTA $43.60", "TOTAL $43.60"]).confirmed_matches.first&.decided_by
    cny = user_with_book("CNY")
    bank_row(cny, "CNY")
    assert_equal "auto", capture(cny, ["PASTA 43.60", "TOTAL 43.60"]).confirmed_matches.first&.decided_by
  end

  test "an earlier dollar-sign assumption in a non-dollar book waits for confirmation on import" do
    user = user_with_book("CNY")
    receipt = capture(user, ["PASTA $43.60", "TOTAL $43.60"])
    extraction = receipt.extraction.deep_dup
    extraction.fetch("fields").fetch("currency")["confidence"] = 0.8
    receipt.update!(extraction: extraction)
    bank_row(user, "CNY")
    assert_empty receipt.reload.confirmed_matches
    assert_not_empty receipt.suggested_matches
    receipt.update!(confirmed_fields: receipt.confirmed_fields | ["currency"])
    assert receipt.currency_trusted?
  end
end
