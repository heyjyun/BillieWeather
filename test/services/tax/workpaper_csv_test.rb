require "test_helper"

class Tax::WorkpaperCsvTest < ActiveSupport::TestCase
  def csv_for(description)
    row = {"transaction_id" => 1, "date" => "2026-01-02", "description" => description, "amount" => "1.00", "currency" => "USD",
           "category" => "x", "tax_class" => "y", "treatment" => "z", "business_pct" => 100, "review_status" => "confirmed"}
    CSV.parse(Tax::Workpaper.csv("transactions" => [row]))[2]
  end

  ["=1+1", " =1+1", "\t=1+1", "　=1+1", "＝1+1", " ＋1", "－1", "@SUM(A1)"].each do |text|
    test "formula text #{text.inspect} is neutralised" do
      assert_equal "'#{text}", csv_for(text)[2]
    end
  end

  test "plain text is unchanged" do
    assert_equal "Coffee", csv_for("Coffee")[2]
  end
end
