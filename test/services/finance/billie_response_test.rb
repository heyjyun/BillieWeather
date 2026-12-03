require "test_helper"

class Finance::BillieResponseTest < ActiveSupport::TestCase
  test "the monthly comparison references tool data and labels each column" do
    layout = Finance::BillieResponse.layout(monthly_summary: {monthly: [{income: "1.20"}]})
    assert_equal "billie-response/1", layout[:version]
    assert_equal ["Month", "Income", "Expenses"], layout[:blocks].last[:labels]
    assert_equal "monthly_summary", layout[:blocks].last[:ref]
    assert_equal ["markdown"], Finance::BillieResponse.layout[:blocks].pluck(:type)
  end
end
