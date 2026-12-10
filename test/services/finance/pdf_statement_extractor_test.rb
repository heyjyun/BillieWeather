require "test_helper"
require "stringio"
require_relative "../../support/finance_pdf_fixture"

class Finance::PdfStatementExtractorTest < ActiveSupport::TestCase
  include FinancePdfFixture

  setup do
    @user = create(:user)
    Finance::Profile.create!(user: @user, currency: "USD")
  end

  test "real PDF text is extracted to a temporary draft without importing transactions" do
    pdf = finance_statement_pdf([
      "Date Description Amount",
      "2026-11-01 Salary +4,200.00",
      "11/02/2026 Coffee -12.34",
      "11/03/2026 Grocery (23.45)"
    ])
    draft = nil
    assert_no_difference ["Finance::Statement.count", "Finance::Transaction.count"] do
      draft = extract(pdf)
    end
    assert_equal @user.id, draft.user_id
    assert_equal "statement.pdf", draft.filename
    assert_equal Digest::SHA256.hexdigest(pdf), draft.sha256
    assert_equal ["+4200.00", "-12.34", "-23.45"], draft.rows.map { |row| row["amount"] }
    assert_equal "2026-11-02", draft.rows[1]["booked_on"]
    assert_in_delta 30.minutes, draft.expires_at - Time.current, 2
    refute draft.expired?
    assert draft.warnings.any? { |warning| warning.include?("wrapped descriptions") }
  end

  test "unsigned values are blank and an unconfirmed year is flagged for review" do
    pdf = finance_statement_pdf(["11/01 Merchant $1,234.56"])
    draft = extract(pdf)
    assert_equal "2026-11-01", draft.rows.first["booked_on"]
    assert_equal "", draft.rows.first["amount"]
    assert draft.warnings.any? { |warning| warning.include?("no debit/credit sign") }
    assert draft.warnings.any? { |warning| warning.include?("could not be confirmed") }
    refute draft.auto_importable?
  end

  test "an explicit year override is still honored and flagged" do
    draft = extract(finance_statement_pdf(["11/01 Merchant -12.00"]), year: 2024)
    assert_equal "2024-11-01", draft.rows.first["booked_on"]
    assert draft.warnings.any? { |warning| warning.include?("December and January") }
    refute draft.auto_importable?
  end

  test "the statement year is detected from the period so no year has to be typed" do
    draft = extract(finance_statement_pdf([
      "Statement Period: 10/01/2025 - 10/31/2025",
      "Opening balance 100.00",
      "10/05 Coffee -4.50",
      "10/20 Salary +1,000.00",
      "Closing balance 1,095.50"
    ]))
    assert_equal ["2025-10-05", "2025-10-20"], draft.rows.map { |row| row["booked_on"] }
    assert_equal ["-4.50", "+1000.00"], draft.rows.map { |row| row["amount"] }
    assert_empty draft.actionable_warnings
    assert draft.auto_importable?
  end

  test "statements spanning December and January get the right year for each row" do
    draft = extract(finance_statement_pdf([
      "Statement Period: 12/15/2025 - 01/14/2026",
      "Opening balance 100.00",
      "12/20 Gift shop -30.00",
      "01/05 Refund +10.00",
      "Closing balance 80.00"
    ]))
    assert_equal ["2025-12-20", "2026-01-05"], draft.rows.map { |row| row["booked_on"] }
    assert draft.auto_importable?
  end

  test "a later print date does not change the statement year" do
    draft = extract(finance_statement_pdf([
      "Statement Period: 10/01/2025 - 10/31/2025",
      "Printed on 11/05/2026",
      "Opening balance 10.00",
      "10/05 Coffee -4.50",
      "Closing balance 5.50"
    ]))
    assert_equal "2025-10-05", draft.rows.first["booked_on"]
    assert draft.auto_importable?
  end

  test "a clear statement is auto importable but any unclear amount needs review" do
    clear = extract(finance_statement_pdf(["Statement Period: 10/01/2025 - 10/31/2025", "Opening balance 10.00",
      "10/05 Coffee -4.50", "Closing balance 5.50"]))
    assert clear.auto_importable?
    unclear = Finance::StatementDraft.new(rows: [{"booked_on" => "2025-10-05", "description" => "Coffee", "amount" => ""}],
      warnings: Finance::PdfStatementExtractor::GENERIC_NOTICES.dup)
    refute unclear.auto_importable?
  end

  test "explicit debit and credit markers are preserved but running balances are never chosen" do
    pdf = finance_statement_pdf([
      "11/01/2026 Merchant 12.34 DR",
      "11/02/2026 Payroll 1,200.00 CR",
      "11/03/2026 11/04/2026 Market -42.50 1,157.50",
      "11/01/2026 Opening balance 100.00"
    ])
    draft = extract(pdf)
    assert_equal ["-12.34", "+1200.00", ""], draft.rows.map { |row| row["amount"] }
    assert_equal "Market", draft.rows.last["description"]
    assert draft.warnings.any? { |warning| warning.include?("multiple amount columns") }
    assert draft.warnings.any? { |warning| warning.include?("two dates") }
    assert draft.warnings.any? { |warning| warning.include?("summary line was skipped") }
  end

  test "unsupported or incomplete text remains reviewable without guessing amounts" do
    draft = extract(finance_statement_pdf([
      "11/01/2026 Card purchase -12.34 CR",
      "11/02/2026 Wrapped description",
      "continued line 100.00"
    ]))
    assert_equal ["", ""], draft.rows.map { |row| row["amount"] }
    assert draft.warnings.any? { |warning| warning.include?("conflicting debit/credit") }
    assert draft.warnings.any? { |warning| warning.include?("no clear trailing amount") }
  end

  test "blank text malformed non PDF and oversized files return useful errors" do
    error = assert_raises(Finance::PdfStatementExtractor::ImportError) { extract(finance_statement_pdf([])) }
    assert_includes error.message, "OCR"
    ["not pdf", "%PDF-1.4\nnot a complete file", "%PDF-" + "a" * Finance::PdfStatementExtractor::MAX_BYTES].each do |raw|
      assert_raises(Finance::PdfStatementExtractor::ImportError) { extract(raw) }
    end
  end

  test "page and candidate row limits reject the entire extraction" do
    assert_raises(Finance::PdfStatementExtractor::ImportError) do
      extract(finance_statement_pdf(["2026-11-01 Test -1.00"], pages: 21))
    end
    parser = Finance::PdfStatementExtractor.new(user: @user, file: nil, currency: "USD")
    assert_raises(Finance::PdfStatementExtractor::ImportError) do
      parser.send(:extract_rows, "2026-11-01 Test -1.00\n" * 501)
    end
  end

  test "parser failures and encryption or timeout return safe actionable messages" do
    pdf = finance_statement_pdf(["2026-11-01 Test -1.00"])
    {
      PDF::Reader::EncryptedPDFError => "encrypted",
      Finance::PdfStatementExtractor::ExtractionTimeout => "too long",
      TypeError => "could not be read"
    }.each do |error_class, expected|
      extractor = Finance::PdfStatementExtractor.new(user: @user, file: upload(pdf), currency: "USD")
      extractor.define_singleton_method(:parse_document) { |_raw| raise error_class, "private parser detail" }
      error = assert_raises(Finance::PdfStatementExtractor::ImportError) { extractor.call }
      assert_includes error.message, expected
      refute_includes error.message, "private parser detail"
    end
  end

  test "expired drafts are recognized and replaced without retaining original bytes" do
    old = extract(finance_statement_pdf(["2026-11-01 Coffee -1.00"]))
    travel 31.minutes do
      assert old.expired?
      fresh = extract(finance_statement_pdf(["2026-11-02 Coffee -2.00"]))
      refute Finance::StatementDraft.exists?(old.id)
      assert fresh.persisted?
      refute fresh.attributes.keys.any? { |key| key.match?(/raw|bytes|original_file/) }
    end
  end

  test "PDF confirmation preserves original identity for duplicate detection" do
    pdf = finance_statement_pdf(["2026-11-01 Coffee -1.00"])
    draft = extract(pdf)
    csv = StringIO.new("Date,Description,Amount\n2026-11-01,Coffee,-1.00\n")
    def csv.original_filename = "reviewed.csv"
    statement = Finance::StatementImporter.new(user: @user, file: csv, currency: "USD",
      source_sha256: draft.sha256, source_filename: draft.filename).call
    assert_equal "statement.pdf", statement.filename
    assert_equal draft.sha256, statement.sha256
    assert_raises(Finance::PdfStatementExtractor::ImportError) { extract(pdf) }
    other = create(:user)
    assert Finance::PdfStatementExtractor.new(user: other, file: upload(pdf), currency: "USD").call.persisted?
  end

  # PWA-098: slash dates were always read month-first.
  test "day-first dates proven by the statement period are read day-first" do
    draft = extract(finance_statement_pdf([
      "Statement period 01/03/2025 to 31/03/2025",
      "Opening balance 100.00",
      "03/03/2025 TESCO STORES -12.50",
      "15/03/2025 Salary +40.00",
      "Closing balance 127.50"
    ]), currency: "GBP")
    assert_equal ["2025-03-03", "2025-03-15"], draft.rows.map { |row| row["booked_on"] }
    assert_empty draft.actionable_warnings
    assert draft.auto_importable?
  end

  test "short day-first dates take the year from a day-first statement period" do
    draft = extract(finance_statement_pdf([
      "Statement period 01/10/2025 to 31/10/2025",
      "05/10 Coffee -4.50",
      "07/10 Lunch -9.00"
    ]), currency: "GBP")
    assert_equal ["2025-10-05", "2025-10-07"], draft.rows.map { |row| row["booked_on"] }
  end

  test "dates that could be day-first or month-first are flagged instead of guessed silently" do
    draft = extract(finance_statement_pdf([
      "Opening balance 100.00",
      "03/04/2025 TESCO STORES -12.50",
      "Closing balance 87.50"
    ]), currency: "GBP")
    assert_equal "2025-04-03", draft.rows.first["booked_on"], "a GBP statement defaults to day-first for review"
    assert draft.actionable_warnings.any? { |warning| warning.include?("day-first or month-first") }
    refute draft.auto_importable?

    us = extract(finance_statement_pdf(["03/04/2025 Coffee -1.00"]))
    assert_equal "2025-03-04", us.rows.first["booked_on"]
    refute us.auto_importable?
  end

  test "monthly dates require review even when one reading spans fewer days" do
    us = extract(finance_statement_pdf([
      "Opening balance 100.00",
      "01/05/2025 Transfer in +10.00",
      "02/05/2025 Transfer in +10.00",
      "03/05/2025 Transfer in +10.00",
      "Closing balance 130.00"
    ]))
    gb = extract(finance_statement_pdf([
      "Opening balance 100.00",
      "05/01/2025 Standing order -10.00",
      "05/02/2025 Standing order -10.00",
      "05/03/2025 Standing order -10.00",
      "Closing balance 70.00"
    ]), currency: "GBP")

    [[us, :mdy, "1/5"], [gb, :dmy, "5/1"]].each do |draft, order, example|
      assert_equal ["2025-01-05", "2025-02-05", "2025-03-05"], draft.rows.map { |row| row["booked_on"] }
      assert_includes draft.actionable_warnings, I18n.t("billie.backend.pdf_date_order_assumed_#{order}", date: example)
      refute draft.auto_importable?
    end
  end

  test "a different date order in a footer or transaction description requires review" do
    [
      ["10/05 Hotel ref 25/09/2025 -50.00", [], "25/09/2025"],
      ["10/05 Hotel -50.00", ["Printed 25/11/2025 page 1"], "25/11/2025"]
    ].each do |transaction, footer, reference|
      draft = extract(finance_statement_pdf([
        "Statement Period: 10/01/2025 - 10/31/2025",
        "Opening balance 100.00",
        transaction,
        "Closing balance 50.00",
        *footer
      ]))
      assert_equal ["2025-10-05"], draft.rows.map { |row| row["booked_on"] }
      assert_includes draft.actionable_warnings, I18n.t("billie.backend.pdf_date_order_apparent_conflict", date: reference)
      refute draft.auto_importable?
    end
  end

  test "a statement that mixes day-first and month-first dates is refused" do
    error = assert_raises(Finance::PdfStatementExtractor::ImportError) do
      extract(finance_statement_pdf(["13/01/2025 Coffee -1.00", "01/14/2025 Lunch -2.00"]))
    end
    assert_includes error.message, "day-first and month-first"
  end

  # PWA-105: a statement whose rows do not add up to its own balances must not import unseen.
  test "rows that do not reconcile with the opening and closing balance need review" do
    draft = extract(finance_statement_pdf([
      "Statement Period: 10/01/2025 - 10/31/2025",
      "Opening balance 1,000.00",
      "10/05 Coffee -4.50",
      "Oct 9 Rent -800.00",
      "10/20 Salary +1,000.00",
      "Closing balance 1,195.50"
    ]))
    assert_equal 2, draft.rows.length
    assert draft.actionable_warnings.any? { |warning| warning.include?("do not add up") }
    refute draft.auto_importable?
  end

  test "rows that reconcile with the balances import automatically, for cards in either sign convention" do
    bank = extract(finance_statement_pdf([
      "Statement Period: 10/01/2025 - 10/31/2025",
      "Beginning balance $1,000.00",
      "10/05 Coffee -4.50",
      "10/20 Salary +1,000.00",
      "Ending balance $1,995.50"
    ]))
    assert bank.auto_importable?, bank.actionable_warnings.inspect
    card = extract(finance_statement_pdf([
      "Statement Period: 11/01/2025 - 11/30/2025",
      "Previous balance 500.00",
      "11/05 Store -50.00",
      "11/20 Payment thank you +500.00",
      "New balance 50.00"
    ]))
    assert card.auto_importable?, card.actionable_warnings.inspect
  end

  test "a statement with no balances to check the rows against needs review" do
    draft = extract(finance_statement_pdf(["Statement Period: 10/01/2025 - 10/31/2025", "10/05 Coffee -4.50"]))
    assert draft.actionable_warnings.any? { |warning| warning.include?("could not be checked") }
    refute draft.auto_importable?
  end

  private

  def upload(raw)
    io = StringIO.new(raw)
    def io.original_filename = "statement.pdf"
    io
  end

  def extract(raw, year: nil, currency: "USD")
    user = @user
    if currency != "USD"
      user = create(:user)
      Finance::Profile.create!(user: user, currency: currency)
    end
    Finance::PdfStatementExtractor.new(user: user, file: upload(raw), currency: currency, year: year).call
  end
end
