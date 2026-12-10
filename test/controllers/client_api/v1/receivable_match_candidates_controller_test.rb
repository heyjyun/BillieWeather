require "test_helper"

class ClientApi::V1::ReceivableMatchCandidatesControllerTest < ActionDispatch::IntegrationTest
  setup do
    @user = create(:onboarded_user, usage_region: "US")
    @customer = Finance::ReceivableCustomer.create!(user: @user, name: "Acme Synthetic")
    @invoice = Finance::ReceivableInvoice.create!(user: @user, customer: @customer, amount: "500.00", currency: "USD",
      issued_on: Date.current - 30, due_on: Date.current - 5)
    @transaction = Finance::Transaction.create!(user: @user, booked_on: Date.current, description: "Acme payment",
      amount: "500.00", kind: "income", source_currency: "USD", entry_origin: "manual")
    @candidate = Finance::ReceivableMatchCandidate.create!(user: @user, invoice: @invoice, ledger_transaction: @transaction, score: "0.9")
    @other = create(:onboarded_user, usage_region: "US")
    @auth = {"Authorization" => "Bearer #{ClientApi::SessionToken.issue(@user).first}"}
  end

  test "confirming records a payment" do
    post "/api/client/v1/finance/receivable_match_candidates/#{@candidate.id}/confirm", headers: @auth
    assert_response :success
    assert_equal "confirmed", response.parsed_body["status"]
    assert_equal "paid", @invoice.reload.status
  end

  test "rejecting, deferring and reversing" do
    post "/api/client/v1/finance/receivable_match_candidates/#{@candidate.id}/defer", headers: @auth
    assert_equal "reviewed_later", response.parsed_body["status"]
    post "/api/client/v1/finance/receivable_match_candidates/#{@candidate.id}/confirm", headers: @auth
    post "/api/client/v1/finance/receivable_match_candidates/#{@candidate.id}/reverse", headers: @auth
    assert_response :success
    assert_equal "reversed", response.parsed_body["status"]
    assert_equal "open", @invoice.reload.status
  end

  test "another person's candidate is a 404" do
    post "/api/client/v1/finance/receivable_match_candidates/#{@candidate.id}/confirm",
      headers: {"Authorization" => "Bearer #{ClientApi::SessionToken.issue(@other).first}"}
    assert_response :not_found
  end

  test "confirming twice records one payment; the second answer is an error code, not a crash" do
    2.times { post "/api/client/v1/finance/receivable_match_candidates/#{@candidate.id}/confirm", headers: @auth }
    assert_response :unprocessable_entity
    assert_equal "not_suggested", response.parsed_body["error"]
    assert_equal 1, @invoice.payments.reload.size
    assert_equal 1, @invoice.collection_events.where(kind: "payment_match_confirmed").count
  end

  test "a match whose ledger transaction is no longer income cannot be confirmed" do
    @transaction.update_columns(excluded: true)
    post "/api/client/v1/finance/receivable_match_candidates/#{@candidate.id}/confirm", headers: @auth
    assert_response :unprocessable_entity
    assert_equal "invalid_transaction", response.parsed_body["error"]
    assert_equal "suggested", @candidate.reload.status
    assert_empty @invoice.payments.reload
  end
end
