require "test_helper"

# Review queue for Finance::Receivables::Reconciler's suggested payment matches (spec §8).
class Finance::ReceivableMatchCandidatesControllerTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include BillieModules::SignInWithFullSidebar

  setup do
    @user = create(:onboarded_user, usage_region: "US")
    @customer = Finance::ReceivableCustomer.create!(user: @user, name: "Acme Synthetic")
    @invoice = Finance::ReceivableInvoice.create!(user: @user, customer: @customer, amount: "500.00", currency: "USD",
      issued_on: Date.current - 30, due_on: Date.current - 5)
    @transaction = Finance::Transaction.create!(user: @user, booked_on: Date.current, description: "Acme payment",
      amount: "500.00", kind: "income", source_currency: "USD", entry_origin: "manual")
    @candidate = Finance::ReceivableMatchCandidate.create!(user: @user, invoice: @invoice, ledger_transaction: @transaction, score: "0.9")
    @other = create(:onboarded_user, usage_region: "US")
    sign_in @user
    get finance_receivables_path
    assert_response :success
  end

  test "confirming a suggested match records a payment and closes the invoice" do
    post confirm_finance_receivable_match_candidate_path(@candidate)
    assert_redirected_to finance_receivables_path
    @candidate.reload
    assert_equal "confirmed", @candidate.status
    assert_not_nil @candidate.resulting_payment
    assert_equal "paid", @invoice.reload.status
  end

  test "rejecting keeps the row as a negative example, never deletes it" do
    post reject_finance_receivable_match_candidate_path(@candidate)
    assert_equal "rejected", @candidate.reload.status
    assert Finance::ReceivableMatchCandidate.exists?(@candidate.id)
  end

  test "deferring moves it to review later, and it can still be confirmed afterward" do
    post defer_finance_receivable_match_candidate_path(@candidate)
    assert_equal "reviewed_later", @candidate.reload.status
    post confirm_finance_receivable_match_candidate_path(@candidate)
    assert_equal "confirmed", @candidate.reload.status
  end

  test "reversing a confirmed match removes the payment and reopens the invoice" do
    post confirm_finance_receivable_match_candidate_path(@candidate)
    post reverse_finance_receivable_match_candidate_path(@candidate)
    @candidate.reload
    assert_equal "reversed", @candidate.status
    assert_nil @candidate.resulting_payment_id
    assert_equal "open", @invoice.reload.status
    assert_empty @invoice.payments
  end

  test "a suggested match cannot be reversed, and a rejected one cannot be confirmed" do
    post reverse_finance_receivable_match_candidate_path(@candidate)
    assert_equal "suggested", @candidate.reload.status
    post reject_finance_receivable_match_candidate_path(@candidate)
    post confirm_finance_receivable_match_candidate_path(@candidate)
    assert_equal "rejected", @candidate.reload.status
  end

  test "another person's match candidate is a 404" do
    sign_out @user
    sign_in @other
    get finance_receivables_path
    post confirm_finance_receivable_match_candidate_path(@candidate)
    assert_response :not_found
    assert_equal "suggested", @candidate.reload.status
  end

  test "a match whose ledger transaction is no longer income is refused with a message, and nothing is recorded" do
    @transaction.update_columns(excluded: true)
    post confirm_finance_receivable_match_candidate_path(@candidate)
    assert_redirected_to finance_receivables_path
    assert_equal I18n.t("billie.receivables.errors.invalid_transaction"), flash[:alert]
    assert_equal "suggested", @candidate.reload.status
    assert_empty @invoice.payments.reload
  end
end
