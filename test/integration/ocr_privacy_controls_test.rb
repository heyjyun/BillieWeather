require "test_helper"
require "support/multi_account_test_helpers"

# OCR privacy controls (campaign claude-852f5f73, workstream E; docs/architecture/ocr/OCR_TEXT_PROTECTION_PLAN.md):
# raw-text retention setting, the admin transfer's optional ocr_text field, and upload rate limits. Synthetic data only.
class OcrPrivacyControlsTest < ActionDispatch::IntegrationTest
  include MultiAccountTestHelpers

  CANARY = "RETENTION-CANARY-OCR-9921"
  LINES = ["SYNTHETIC CAFE", "11/16/2026 6:42 PM", "TEA 4.50", "TOTAL 4.50", CANARY].freeze

  setup do
    @user = ma_user("privacy-ocr@example.com", "Privacy")
    Finance::Profile.find_or_create_by!(user_id: @user.id) { |profile| profile.currency = "USD" }
    Finance::Profile.where(user_id: @user.id).update_all(currency: "USD")
  end

  def with_env(name, value)
    previous = ENV[name]
    value.nil? ? ENV.delete(name) : ENV[name] = value
    yield
  ensure
    previous.nil? ? ENV.delete(name) : ENV[name] = previous
  end

  def ingest(lines = LINES)
    Finance::ReceiptIngestion.call(user: @user, source: "app", lines: lines.map { |text| {text: text, confidence: 0.9} }).receipt
  end

  # rate_limit counts in the controller's cache store, a NullStore in tests (see client_api/v1/rate_limits_test.rb).
  def with_counting_store(controller)
    store = controller.cache_store
    memory = ActiveSupport::Cache::MemoryStore.new
    store.define_singleton_method(:increment) { |*args, **options| memory.increment(*args, **options) }
    yield
  ensure
    store.singleton_class.send(:remove_method, :increment) if store.singleton_class.method_defined?(:increment, false)
  end

  test "retention defaults to keep, which stores the text exactly as before" do
    with_env("BILLIE_OCR_TEXT_RETENTION", nil) do
      assert_equal "keep", Finance::OcrTextRetention.mode
      assert_includes ingest.ocr_text, CANARY
    end
    with_env("BILLIE_OCR_TEXT_RETENTION", "nonsense") { assert_equal "keep", Finance::OcrTextRetention.mode }
  end

  test "structured_only keeps the parsed fields and drops the raw text, for new rows only" do
    old = ingest
    with_env("BILLIE_OCR_TEXT_RETENTION", "structured_only") do
      fresh = ingest(["OTHER SHOP", "TOTAL 9.00", CANARY + "-2"])
      assert_nil fresh.ocr_text
      assert_equal BigDecimal("9.00"), fresh.total
      assert fresh.extraction.present?
      assert_includes old.reload.ocr_text, CANARY
    end
  end

  test "browser OCR upload honours structured_only" do
    with_env("BILLIE_OCR_TEXT_RETENTION", "structured_only") do
      result = Finance::ReceiptIngestion.call(user: @user, source: "upload", text: "SYNTHETIC CAFE\n#{CANARY}\nTOTAL $10.25", engine: "browser-local")
      assert_nil result.receipt.ocr_text
      assert_equal BigDecimal("10.25"), result.receipt.total
    end
  end

  test "the transfer catalog exports ocr_text by default and omits it when switched off" do
    receipt = ingest
    dataset = OfficialAccountSync::Dataset.new(@user)
    with_env("BILLIE_TRANSFER_RECEIPT_OCR_TEXT", nil) do
      row = dataset.snapshot(["receipts"]).fetch("receipts").sole
      assert_includes row["ocr_text"], CANARY
    end
    with_env("BILLIE_TRANSFER_RECEIPT_OCR_TEXT", "0") do
      row = dataset.snapshot(["receipts"]).fetch("receipts").sole
      assert_not row.key?("ocr_text")
      assert_not_includes row.to_json, CANARY
      assert_equal receipt.uuid, row["uuid"]
    end
  end

  test "the transfer accepts receipt rows with and without ocr_text; a switched-off import ignores the text" do
    full = OfficialAccountSync::Catalog::TABLES.fetch("receipts").fields
    assert OfficialAccountSync::Catalog.accepts_fields?("receipts", full)
    assert OfficialAccountSync::Catalog.accepts_fields?("receipts", full - ["ocr_text"])
    assert_not OfficialAccountSync::Catalog.accepts_fields?("receipts", full - ["total"])
    assert_not OfficialAccountSync::Catalog.accepts_fields?("receipts", full + ["user_id"])
    assert_not OfficialAccountSync::Catalog.accepts_fields?("transactions", OfficialAccountSync::Catalog::TABLES.fetch("transactions").fields - ["note"])

    source = ingest
    row = OfficialAccountSync::Dataset.new(@user).snapshot(["receipts"]).fetch("receipts").sole
    other = ma_user("privacy-ocr-dest@example.com", "Dest")
    # The destination is another environment in reality; uuids are unique per database, so remove the source row here.
    Finance::Receipt.where(id: source.id).delete_all
    with_env("BILLIE_TRANSFER_RECEIPT_OCR_TEXT", "0") do
      OfficialAccountSync::Dataset.new(other).write!("receipts", row)
    end
    copied = Finance::Receipt.find_by!(user_id: other.id, uuid: source.uuid)
    assert_nil copied.ocr_text
    assert_equal BigDecimal("4.50"), copied.total
  end

  test "web receipt upload is limited per account" do
    ma_sign_in(@user)
    with_counting_store(Finance::ReceiptsController) do
      statuses = Array.new(31) do
        post finance_receipts_path, params: {browser_document: {text: "x", checksum: "z"}}
        response.status
      end
      assert_not_includes statuses.first(30), 429
      assert_equal 429, statuses.last
      assert_equal "60", response.headers["Retry-After"]
    end
  end

  test "web receipt upload is limited per address across accounts" do
    other = ma_user("privacy-ocr-ip@example.com", "Ip")
    # One signed-in browser per account, signed in before counting starts: the counting store is the shared
    # Rails.cache, so signing in again on every round would trip the sign-in limit (10/min/IP) instead.
    browsers = [@user, other].map { |user| open_session.tap { |browser| ma_sign_in(user, client: browser) } }
    with_counting_store(Finance::ReceiptsController) do
      statuses = []
      70.times do |i|
        browser = browsers[i % 2]
        browser.post finance_receipts_path, params: {browser_document: {text: "x", checksum: "z"}}, env: {"REMOTE_ADDR" => "198.51.100.40"}
        statuses << browser.response.status
      end
      assert_not_includes statuses.first(60), 429
      assert_equal 429, statuses.last
    end
  end

  test "statement upload and preview are limited per account" do
    ma_sign_in(@user)
    with_counting_store(Finance::StatementsController) do
      statuses = Array.new(31) do
        post preview_finance_statements_path
        response.status
      end
      assert_equal 429, statuses.last
      assert_not_includes statuses.first(30), 429
    end
  end

  test "client API receipt capture is limited per account even from different addresses" do
    _record, token = Finance::CaptureToken.issue!(user: @user, name: "limit")
    with_counting_store(ClientApi::V1::ReceiptsController) do
      statuses = Array.new(31) do |i|
        post "/api/client/v1/finance/receipts", headers: {"Authorization" => "Bearer #{token}"}, as: :json,
          params: {receipt: {text: "SHOP #{i}\nTOTAL #{i + 1}.00"}}, env: {"REMOTE_ADDR" => "198.51.100.#{i + 1}"}
        response.status
      end
      assert_not_includes statuses.first(30), 429
      assert_equal 429, statuses.last
      assert_equal({"error" => "rate_limited"}, response.parsed_body)
    end
  end
end
