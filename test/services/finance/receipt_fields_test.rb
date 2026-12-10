require "test_helper"

# Amount text a person typed: the same comma rule as clients/universal/src/services/receipt.ts amountCents,
# but strict: anything ambiguous is amount_invalid, never a guess.
class Finance::ReceiptFieldsTest < ActiveSupport::TestCase
  def total(text) = Finance::ReceiptFields.clean(nil, "total" => text)[:total]

  {"12,50" => "12.50", "1,5" => "1.5", "$12,50" => "12.5", "1,234.56" => "1234.56", "1,234" => "1234",
   "$1,234,567.89" => "1234567.89", "12.50" => "12.5", "12" => "12"}.each do |text, expected|
    test "total #{text.inspect} reads as #{expected}" do
      assert_equal BigDecimal(expected), total(text)
    end
  end

  ["12,345,6", "1,2,3", "12,5000", "1.234,56", "1,234.5,6", ",50", "12,"].each do |text|
    test "total #{text.inspect} is amount_invalid" do
      error = assert_raises(Finance::Ledger::Invalid) { total(text) }
      assert_equal ["total_invalid"], error.codes
    end
  end
end
