require "test_helper"

class FinanceBrowserOcrTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  setup do
    @previous_ocr = ENV["BILLIE_OCR_ENABLED"]
    ENV["BILLIE_OCR_ENABLED"] = "1"
    @user = create(:onboarded_user, usage_region: "US")
    sign_in @user
  end

  teardown { ENV["BILLIE_OCR_ENABLED"] = @previous_ocr }

  test "receipt reading is disabled by default and manual entry remains available" do
    ENV.delete("BILLIE_OCR_ENABLED")
    get finance_receipts_path
    assert_response :success
    assert_select "form[data-browser-ocr], #scan-receipt", count: 0
    assert_select "#manual-receipt"
    post finance_receipts_path, params: {browser_document: {text: "test"}}
    assert_response :service_unavailable
  end

  test "local readers submit only reviewed text and preserve separate original-file imports" do
    [finance_receipts_path, finance_statements_path].each do |url|
      get url
      assert_response :success
      assert_select "form[data-browser-ocr] input[type=file]:not([name])", count: 1
      assert_select "form[data-browser-ocr] input[type=file][name]", count: 0
      assert_select "form[data-browser-ocr] button[type=submit][disabled]", count: 1
      assert_select "details input[type=file][name]"
    end

    doc = {text: "SYNTHETIC COFFEE\n11/24/2026\n2 x Tea 4.50 9.00\nSUBTOTAL $9.00\nTAX $1.25\nTOTAL $10.25\nCASH",
           checksum: "a" * 64, filename: "synthetic.png"}
    2.times { post finance_receipts_path, params: {browser_document: doc} }
    receipt = @user.finance_receipts.sole
    assert_redirected_to finance_receipt_path(receipt)
    assert_equal BigDecimal("10.25"), receipt.total
    refute receipt.file.attached?
    assert_equal "2", receipt.extraction.fetch("lineItems").first.fetch("quantity")
  end

  test "Rails filters the document envelope and persisted OCR SQL bind values" do
    filter = ActiveSupport::ParameterFilter.new(Rails.application.config.filter_parameters)
    %w[browser_document ocr_text extraction lines text].each do |attribute|
      assert_equal "[FILTERED]", filter.filter_param(attribute, "synthetic OCR canary")
    end
    filter = ActiveSupport::ParameterFilter.new(Finance::Receipt.filter_attributes)
    %w[ocr_text extraction].each { |attribute| assert_equal "[FILTERED]", filter.filter_param(attribute, "synthetic OCR canary") }
  end

  test "receipt text and lines never reach the request log, for the website and the client API" do
    # Not the first line: the first line becomes the merchant name, which is ledger data (audit summary), not OCR text.
    canary = "LOG-CANARY-OCR-TEXT-7731"
    io = StringIO.new
    previous = Rails.logger
    Rails.logger = ActiveSupport::TaggedLogging.new(Logger.new(io))
    ActionController::Base.logger = ActiveRecord::Base.logger = Rails.logger
    begin
      post finance_receipts_path, params: {browser_document: {text: "SYNTHETIC LOG CAFE\n#{canary}\nTOTAL $10.25", checksum: "c" * 64, filename: "x.png"}}
      post "/api/client/v1/session", params: {email: @user.email, password: @user.password}, as: :json if @user.password.present?
      _record, token = Finance::CaptureToken.issue!(user: @user, name: "log test")
      post "/api/client/v1/finance/receipts", headers: {"Authorization" => "Bearer #{token}"}, as: :json,
        params: {receipt: {text: "SYNTHETIC LOG CAFE\n#{canary}\nTOTAL 4.00", lines: [{text: "SYNTHETIC LOG CAFE", confidence: 0.9}, {text: canary, confidence: 0.9}]}}
    ensure
      Rails.logger = previous
      ActionController::Base.logger = ActiveRecord::Base.logger = previous
    end
    log = io.string
    assert_includes log, "Parameters:", "the request was logged"
    assert_match(/INSERT INTO "finance_receipts"/, log, "the insert was logged too")
    refute_includes log, canary
    assert_includes log, "[FILTERED]"
  end

  test "recognized statement text can only create an owner-scoped draft for review" do
    doc = {text: "2026-11-24 Synthetic Coffee -10.25", filename: "synthetic.pdf", checksum: "b" * 64}
    post finance_statements_path, params: {browser_document: doc}
    draft = @user.finance_statement_drafts.sole
    assert_redirected_to finance_statement_draft_path(draft)
    assert_equal "Synthetic Coffee", draft.rows.first.fetch("description")
    assert_equal "-10.25", draft.rows.first.fetch("amount")
    assert_empty @user.finance_transactions
    post finance_statements_path, params: {browser_document: doc.merge(checksum: "invalid")}
    assert_response :unprocessable_entity
    assert_equal 1, @user.finance_statement_drafts.count
  end
end
