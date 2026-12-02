require "test_helper"

# Receipt validation contract shared with the TypeScript clients
# (packages/finance-core/test/financial/receiptValidation.test.ts): both replay validate-cases.json.
class Finance::ReceiptValidatorTest < ActiveSupport::TestCase
  CASES = JSON.parse(File.read(Rails.root.join("packages/finance-core/fixtures/receipts/validate-cases.json")))["cases"]

  CASES.each do |c|
    test "validate: #{c["name"]}" do
      result = Finance::ReceiptValidator.validate(c["input"], c["options"] || {})
      c["expect"]["fields"].each do |field, (status, reasons)|
        assert_equal status, result.dig("fields", field, "status"), field
        assert_equal reasons, result.dig("fields", field, "reasons"), field if reasons
      end
      balanced = c["expect"]["balanced"]
      balanced.nil? ? assert_nil(result.dig("arithmetic", "balanced")) : assert_equal(balanced, result.dig("arithmetic", "balanced"))
    end
  end

  test "reconciles? ignores confidence and needs exact arithmetic" do
    ok = Finance::ReceiptValidator.validate({"total" => "12.50", "subtotal" => "11.50", "tax" => "1.00", "currency" => "USD"}, "confidences" => {"total" => 0.1})
    off = Finance::ReceiptValidator.validate({"total" => "12.51", "subtotal" => "11.50", "tax" => "1.00", "currency" => "USD"}, "confidences" => {"total" => 1.0})
    alone = Finance::ReceiptValidator.validate({"total" => "12.50", "currency" => "USD"})
    yen = Finance::ReceiptValidator.validate({"total" => "1200.50", "currency" => "JPY"})
    assert_equal [true, false, true, false], [ok, off, alone, yen].map { |v| Finance::ReceiptValidator.reconciles?(v) }
  end
end
