require "test_helper"

# SEM-6 (ADR-009, semv3_loan_split_preview): the read-only split preview of an IMPORTED outflow against a loan account.
# Synthetic data only.
class Finance::Financing::LoanPaymentsImportPreviewTest < ActiveSupport::TestCase
  setup do
    @user = create(:onboarded_user)
    Finance::Profile.find_or_create_by!(user_id: @user.id) { |profile| profile.currency = "USD" }
    @today = @user.finance_today
    @checking = @user.finance_bank_accounts.create!(manual: true, name: "Synthetic checking", account_type: "checking", currency: "USD", opening_balance: 5000, opening_balance_on: @today - 60)
    @loan = @user.finance_bank_accounts.create!(manual: true, name: "Synthetic car loan", account_type: "loan", currency: "USD", opening_balance: -12_000, opening_balance_on: @today - 60)
    @terms = Finance::LoanTerms.create!(user: @user, bank_account: @loan, contractual_rate: 6, payment_frequency: "monthly", scheduled_payment: "300",
      next_payment_on: @today - 1, origination_on: @today - 60, status: "active")
    @payments = Finance::Financing::LoanPayments.new(@user)
  end

  def statement_for(user, account) = ((@statements ||= {})[[user.id, account.id]] ||= Finance::Statement.create!(user: user, bank_account: account, filename: "s.csv", currency: "USD", sha256: SecureRandom.hex(32), transaction_count: 1))

  def imported(amount: -300, origin: "import", account: @checking)
    Finance::Transaction.create!(user: @user, bank_account: account, statement: (origin == "import" ? statement_for(@user, account) : nil), entry_origin: origin, kind: "expense", booked_on: @today - 1,
      original_description: "AUTO LOAN PMT", description: "AUTO LOAN PMT", amount: amount)
  end

  test "an imported payment gets an estimated split and nothing is written" do
    entry = imported
    before = [Finance::Transaction.count, Finance::AuditEvent.count, Finance::TransactionLink.count, Finance::BankAccount.balances_for(@user)[@loan.id]]
    preview = @payments.imported_split_preview(entry, loan: @loan)
    assert_equal "estimated", preview["status"]
    assert_equal BigDecimal(300), preview["payment"]
    assert_equal BigDecimal("60.00"), preview["interest"]
    assert_equal BigDecimal("240.00"), preview["principal"]
    assert_equal preview["payment"], preview["principal"] + preview["interest"] + preview["fees"] + preview["escrow"]
    assert_equal before, [Finance::Transaction.count, Finance::AuditEvent.count, Finance::TransactionLink.count, Finance::BankAccount.balances_for(@user)[@loan.id]]
  end

  test "a missing rate is incomplete, never zero interest" do
    @terms.update!(contractual_rate: nil)
    preview = @payments.imported_split_preview(imported, loan: @loan)
    assert_equal "incomplete", preview["status"]
    assert_includes preview["missing"], "interest"
    assert_nil preview["interest"]
  end

  test "manual rows, inflows, non-loans and other people's rows are refused" do
    assert_equal "not_imported", @payments.imported_split_preview(imported(origin: "manual"), loan: @loan)["reason"]
    assert_equal "not_an_outflow", @payments.imported_split_preview(imported(amount: 300), loan: @loan)["reason"]
    assert_equal "not_a_loan", @payments.imported_split_preview(imported, loan: @checking)["reason"]
    other = create(:onboarded_user)
    assert_equal "not_found", Finance::Financing::LoanPayments.new(other).imported_split_preview(imported, loan: @loan)["reason"]
    assert_equal "refused", @payments.imported_split_preview(imported(amount: -300).tap { |e| e.update_columns(deleted_at: Time.current) }, loan: @loan)["status"]
  end
end
