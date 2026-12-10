require "test_helper"

# PWA-101: a receipt that prints a bare "$" is assumed to be in the book's currency only when the book is a
# dollar currency. With any other book the sign contradicts the assumption: the parser reads the currency
# below ReceiptParser::ASSUMED_CURRENCY_MIN and Receipt#currency_trusted? is false until a person confirms
# the currency. Synthetic data only.
class Finance::ReceiptCurrencyAssumptionTest < ActiveSupport::TestCase
  def user_with_book(currency)
    user = create(:onboarded_user, usage_region: "US")
    Finance::Profile.find_or_create_by!(user_id: user.id) { |profile| profile.currency = currency }
    Finance::Profile.where(user_id: user.id).update_all(currency: currency)
    user
  end

  def capture(user, body)
    lines = (["HARBOR CAFE", "12 Main St", "11/16/2026 7:10 PM"] + body).map { |text| {text: text, confidence: 0.99} }
    Finance::ReceiptIngestion.call(user: user, source: "app", lines: lines).receipt
  end

  def currency_confidence(text, book)
    result = Finance::ReceiptParser.parse(text, default_currency: book)
    [result.dig("fields", "currency", "value"), result.dig("fields", "currency", "confidence"), result["issues"].include?("currency_assumed")]
  end

  test "parser: a bare $ supports only a dollar book" do
    assert_equal ["USD", 0.8, true], currency_confidence("CAFE\nTotal $9.50", "USD")
    assert_equal ["CAD", 0.8, true], currency_confidence("CAFE\nTotal $9.50", "CAD")
    assert_equal ["CNY", 0.3, true], currency_confidence("CAFE\nTotal $9.50", "CNY")
    assert_equal ["EUR", 0.3, true], currency_confidence("CAFE\nTotal $9.50", "EUR")
    assert_equal ["CNY", 0.6, true], currency_confidence("CAFE\nTotal 9.50", "CNY")
    assert_equal ["USD", 0.95, false], currency_confidence("CAFE\nTotal USD 9.50", "CNY")
  end

  test "a $ receipt in a non-dollar book is not trusted until a person confirms the currency" do
    receipt = capture(user_with_book("CNY"), ["LATTE $43.60", "TOTAL $43.60"])
    assert_equal "CNY", receipt.currency
    assert_includes receipt.issues, "currency_assumed"
    assert receipt.confident?, "merchant, date and total are read with confidence: only the currency is in doubt"
    refute receipt.currency_trusted?
    receipt.update!(confirmed_fields: receipt.confirmed_fields | ["currency"])
    assert receipt.currency_trusted?
  end

  test "an assumption nothing contradicts stays trusted" do
    assert capture(user_with_book("USD"), ["LATTE $43.60", "TOTAL $43.60"]).currency_trusted?
    assert capture(user_with_book("CNY"), ["LATTE 43.60", "TOTAL 43.60"]).currency_trusted?
  end

  test "a printed currency is trusted" do
    receipt = capture(user_with_book("CNY"), ["LATTE 43.60", "TOTAL USD 43.60"])
    assert_equal "USD", receipt.currency
    assert receipt.currency_trusted?
  end
end
