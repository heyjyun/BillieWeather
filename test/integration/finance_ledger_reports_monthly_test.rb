require "test_helper"

# Reports › Monthly trend covers twelve whole calendar months ending with the period's month. The window
# used to start on (end_date << 11), so for a period ending on the 30th or 31st the oldest month held only
# the last day or two of that month (Demo Data Studio A-2: "Jan 2026" showed $8.20 instead of $5,353.37).
class FinanceLedgerReportsMonthlyTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include BillieModules::SignInWithFullSidebar

  setup do
    @user = create(:onboarded_user, usage_region: "US", time_zone: "UTC")
    @checking = @user.finance_bank_accounts.create!(name: "Checking", custom_name: "Checking", account_type: "checking", currency: "USD",
      opening_balance: 0, opening_balance_on: Date.new(2025, 1, 1), include_in_net_worth: true, manual: true)
    ledger = Finance::Ledger.new(@user)
    [["2025-12-02", "expense", "41.00"], ["2025-12-31", "expense", "8.20"], ["2025-12-15", "income", "900.00"], ["2025-11-20", "expense", "77.00"]].each do |on, kind, amount|
      ledger.create({booked_on: on, kind: kind, amount: amount, account_id: @checking.id, description: "Synthetic #{kind}"}, actor: "user", origin: "manual")
    end
    sign_in @user
  end

  test "the monthly trend starts on the first day of the oldest month" do
    get finance_ledger_report_path(preset: "custom", start_date: "2026-11-01", end_date: "2026-11-30")
    assert_response :success
    rows = css_select("#monthly-table tbody tr").map { |row| row.css("td").map { |cell| cell.text.squish } }
    december = rows.find { |cells| cells.first == "Dec 2025" }
    assert december, rows.inspect
    assert_equal ["$900.00", "$49.20"], december[1, 2], "the whole of December 2025, not only its last day"
    assert_nil rows.find { |cells| cells.first == "Nov 2025" }, "twelve months: Dec 2025 to Nov 2026"
  end
end
