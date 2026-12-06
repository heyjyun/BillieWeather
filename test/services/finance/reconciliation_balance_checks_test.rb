require "test_helper"
require "csv"
require "stringio"

# Statement continuity (ReconciliationReport#balance_checks) is computed from one grouped query; the
# movements must equal the per-pair SUM it replaced, for cash and card accounts.
class Finance::ReconciliationBalanceChecksTest < ActiveSupport::TestCase
  setup do
    @user = create(:onboarded_user, usage_region: "US")
    Finance::Profile.create!(user: @user, currency: "USD")
  end

  def import(rows, name:, account_number:, account_kind: "Checking")
    csv = CSV.generate do |out|
      out << ["Date", "Description", "Amount", "Balance", "Bank", "Account Number", "Account Type"]
      rows.each { |row| out << row + ["Chase", account_number, account_kind] }
    end
    io = StringIO.new(csv)
    io.define_singleton_method(:original_filename) { name }
    Finance::StatementImporter.new(user: @user, file: io, currency: "USD").call
  end

  def per_pair_sum(account, from_on, to_on)
    movements = Finance::Transaction.live.where(user_id: @user.id).where.not(statement_id: nil)
      .where(booked_on: (from_on + 1)..to_on, statement_id: account.statements.map(&:id)).sum(:amount)
    account.liability? ? -movements : movements
  end

  test "movements and differences match the per-pair sums" do
    import([["2025-09-02", "Salary", "1000.00", ""], ["2025-09-28", "Rent", "-400.00", "600.00"]], name: "sep.csv", account_number: "1111")
    import([["2025-10-03", "Coffee", "-4.50", ""], ["2025-10-03", "Lunch", "-12.00", ""], ["2025-10-30", "Salary", "1000.00", "1580.00"]], name: "oct.csv", account_number: "1111")
    import([["2025-11-04", "Groceries", "-80.25", ""], ["2025-11-29", "Refund", "10.00", "1500.00"]], name: "nov.csv", account_number: "1111")
    import([["2025-10-05", "Card purchase", "-30.00", "30.00"]], name: "card-oct.csv", account_number: "2222", account_kind: "Credit Card")
    import([["2025-11-05", "Card purchase", "-45.00", "70.00"]], name: "card-nov.csv", account_number: "2222", account_kind: "Credit Card")

    checks = Finance::ReconciliationReport.new(@user, today: Date.new(2025, 12, 1)).balance_checks
    assert_operator checks.size, :>=, 3
    checks.each do |check|
      expected = per_pair_sum(check.account, check.from_on, check.to_on)
      assert_equal expected, check.movements, "#{check.account.display_name} #{check.from_on}..#{check.to_on}"
      assert_equal check.closing - (check.opening + expected), check.difference
    end
    assert checks.any? { |check| check.account.liability? }, "the card account is checked too"
  end
end
