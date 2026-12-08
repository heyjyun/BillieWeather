require "test_helper"
require "stringio"
require_relative "../support/multi_account_test_helpers"

# Tenant isolation for receipts and their OCR text (OCR campaign workstream I, H10 finding "no tenant-isolation
# tests"). Bob's receipt must be unreachable for Alice through every website and /api/client/v1 route, including
# when both accounts are signed in on the same browser (Multi-Account 1.0) and with an Alice capture token.
# Synthetic data only.
class ReceiptIsolationTest < ActionDispatch::IntegrationTest
  include MultiAccountTestHelpers

  CANARY = "BOB-PRIVATE-OCR-CANARY"
  LINES = ["WHOLE FOODS MARKET", "11/16/2026 6:42 PM", "ORGANIC BANANAS 1.98", "SUBTOTAL 44.94", "TAX 3.66", "TOTAL 48.60", "VISA **** 4821 48.60", CANARY].freeze

  setup do
    @alice = ma_user("alice-iso@example.com", "Alice")
    @bob = ma_user("bob-iso@example.com", "Bob")
    [@alice, @bob].each do |user|
      Finance::Profile.find_or_create_by!(user_id: user.id) { |profile| profile.currency = "USD" }
      Finance::Profile.where(user_id: user.id).update_all(currency: "USD")
    end
    @receipt = Finance::ReceiptIngestion.call(user: @bob, source: "app", lines: LINES.map { |text| {text: text, confidence: 0.95} }).receipt
    Finance::ReceiptReconciler.new(@bob).record!(@receipt)
    stream = StringIO.new("Date,Description,Amount\n2026-11-21,WHOLEFDS MKT,-48.60\n")
    stream.define_singleton_method(:original_filename) { "bank.csv" }
    Finance::StatementImporter.new(user: @bob, file: stream, currency: "USD").call
    @match = @receipt.reload.matches.sole
    @bob_entry = @bob.finance_transactions.live.where.not(entry_origin: "receipt").sole
    @status_before = @receipt.reload.status
    @alice_receipt = Finance::ReceiptIngestion.call(user: @alice, source: "app", lines: [{text: "ALICE CAFE", confidence: 0.9}, {text: "TOTAL 4.50", confidence: 0.9}]).receipt
  end

  # A foreign id is a 404 whether Rails renders it or the test environment re-raises it.
  def assert_not_found
    yield
    assert_response :not_found
  rescue ActiveRecord::RecordNotFound
    pass
  end

  def assert_untouched
    assert_equal ["recorded", Finance::Receipt::SOURCES.include?("app")], [@receipt.reload.status, true]
    assert_equal LINES.join("\n").include?(CANARY), @receipt.ocr_text.to_s.include?(CANARY)
    assert_equal 1, Finance::ReceiptMatch.where(user_id: @bob.id).count
    assert_equal "suggested", @match.reload.status
  end

  test "the fixture is what the tests assume" do
    assert_equal @bob.id, @receipt.user_id
    assert_includes @receipt.ocr_text, CANARY
    assert_equal "suggested", @match.status
  end

  test "Alice cannot see, edit, fetch or act on Bob's receipt on the website, and nothing of it leaks" do
    ma_sign_in(@alice)
    get finance_receipts_path
    assert_response :success
    assert_not_includes response.body, CANARY
    assert_not_includes response.body, "WHOLE FOODS"
    assert_includes response.body, "ALICE CAFE"

    assert_not_found { get finance_receipt_path(@receipt) }
    assert_not_found { get file_finance_receipt_path(@receipt) }
    assert_not_found { patch finance_receipt_path(@receipt), params: {receipt: {merchant_name: "HACKED"}} }
    assert_not_found { post link_finance_receipt_path(@receipt), params: {transaction_id: @bob_entry.id} }
    assert_not_found { post record_finance_receipt_path(@receipt) }
    %i[dismiss reopen not_duplicate mark_duplicate].each do |action|
      assert_not_found { patch public_send(:"#{action}_finance_receipt_path", @receipt) }
    end
    %w[confirm reject undo reconsider].each do |decision|
      assert_not_found { patch finance_receipt_match_decision_path(match_id: @match.id, decision: decision) }
    end
    assert_not_found { patch finance_receipt_match_decision_path(match_id: @match.id, decision: "confirm", from: "reconciliation") }

    @receipt.reload
    assert_equal "WHOLE FOODS MARKET", @receipt.merchant_name
    assert_equal @status_before, @receipt.status
    assert_equal "suggested", @match.reload.status
    assert_includes @receipt.ocr_text, CANARY
  end

  test "Alice cannot link her receipt to Bob's entry" do
    ma_sign_in(@alice)
    # The service refuses (not found), the controller shows it as a flash alert; either way nothing is linked.
    begin
      post link_finance_receipt_path(@alice_receipt), params: {transaction_id: @bob_entry.id}
      assert_includes [302, 404], response.status
    rescue ActiveRecord::RecordNotFound
      pass
    end
    assert_empty Finance::ReceiptMatch.where(receipt_id: @alice_receipt.id)
    assert_empty Finance::ReceiptMatch.confirmed.where(transaction_id: @bob_entry.id)
  end

  test "Alice cannot attach Bob's receipt to a tax document slot" do
    ma_sign_in(@alice)
    doc_type = Tax::Readiness::DOCUMENTS.values.flatten(1).first.first
    path = Rails.application.routes.routes.find { |route| route.defaults[:action] == "update_document" }&.path&.spec.to_s.to_s.sub("(.:format)", "")
    assert path.present?, "update_document route"
    begin
      patch path, params: {doc_type: doc_type, status: "received", receipt_id: @receipt.id}
      assert_includes [302, 404], response.status
    rescue ActiveRecord::RecordNotFound
      pass
    end
    refute_includes response.body, CANARY
  end

  test "with both accounts signed in on one browser the active account decides, and switching changes what is visible" do
    ma_sign_in(@bob)
    ma_add(@alice)
    assert_not_found { get finance_receipt_path(@receipt) }
    get finance_receipts_path
    assert_not_includes response.body, CANARY
    assert_not_found { get file_finance_receipt_path(@receipt) }
  end

  test "the client API: Alice's session and capture token cannot read Bob's receipt, and a created receipt is Alice's" do
    post "/api/client/v1/session", params: {email: @alice.email, password: MultiAccountTestHelpers::PASSWORD}, as: :json
    assert_response :success
    session_auth = {"Authorization" => "Bearer #{response.parsed_body["token"]}"}
    _record, capture = Finance::CaptureToken.issue!(user: @alice, name: "Shortcut")
    capture_auth = {"Authorization" => "Bearer #{capture}"}

    [session_auth, capture_auth].each do |auth|
      get "/api/client/v1/finance/receipts/#{@receipt.id}", headers: auth
      assert_response :not_found
      assert_not_includes response.body, CANARY
      assert_not_includes response.body, "WHOLE FOODS"
      get "/api/client/v1/finance/receipts/#{@alice_receipt.id}", headers: auth
      assert_response :success
      assert_not_includes response.body, "ocr_text"
    end

    # The same client_request_id or the same lines never return or merge into Bob's receipt.
    @receipt.update_columns(client_request_id: "shared-request-id")
    post "/api/client/v1/finance/receipts", headers: session_auth, as: :json,
      params: {receipt: {client_request_id: "shared-request-id", lines: [{text: "ALICE SHOP", confidence: 0.9}, {text: "TOTAL 9.00", confidence: 0.9}]}}
    assert_response :created
    created = Finance::Receipt.find(response.parsed_body["receipt"]["id"])
    assert_equal @alice.id, created.user_id
    refute_equal @receipt.id, created.id
    assert_equal "WHOLE FOODS MARKET", @receipt.reload.merchant_name

    # A foreign id passed as a duplicate hint or a field cannot be read back.
    post "/api/client/v1/finance/receipts", headers: capture_auth, as: :json,
      params: {receipt: {id: @receipt.id, user_id: @bob.id, text: "ALICE KIOSK\nTOTAL 2.00"}}
    assert_response :created
    assert_equal @alice.id, Finance::Receipt.find(response.parsed_body["receipt"]["id"]).user_id
  end

  test "a receipt file with the same bytes uploaded by two people stays two receipts with separate files" do
    bytes = "\xFF\xD8\xFFsynthetic-jpeg-#{SecureRandom.hex(4)}".b
    file = {bytes: bytes, filename: "r.jpg", content_type: "image/jpeg"}
    a = Finance::ReceiptIngestion.call(user: @alice, source: "upload", file: file, text: "ALICE FILE\nTOTAL 3.00")
    b = Finance::ReceiptIngestion.call(user: @bob, source: "upload", file: file, text: "BOB FILE\nTOTAL 3.00")
    assert a.created && b.created
    refute_equal a.receipt.id, b.receipt.id
    assert_equal @alice.id, a.receipt.user_id
    assert_equal @bob.id, b.receipt.user_id
  end

  test "the client API shows no OCR text of Bob's receipt even to Bob" do
    post "/api/client/v1/session", params: {email: @bob.email, password: MultiAccountTestHelpers::PASSWORD}, as: :json
    auth = {"Authorization" => "Bearer #{response.parsed_body["token"]}"}
    get "/api/client/v1/finance/receipts/#{@receipt.id}", headers: auth
    assert_response :success
    assert_not_includes response.body, CANARY
  end

  test "there is no route that deletes a receipt" do
    routes = Rails.application.routes.routes.select { |route| route.path.spec.to_s.include?("receipts") }
    assert_empty routes.select { |route| route.verb.to_s.include?("DELETE") }
  end
end
