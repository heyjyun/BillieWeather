require "test_helper"
require "stringio"
require_relative "../../support/finance_pdf_fixture"

# VL2-f adversarial checks for 24bb221f (PWA-098/105). Copy into test/services/finance/ to run.
class Finance::PdfDateOrderAdversarialTest < ActiveSupport::TestCase
  include FinancePdfFixture

  # A USD quarterly savings statement with one transfer on the 5th of each month and no day above 12
  # anywhere. Read month-first (the issuer's order and the pre-24bb221f behaviour) the rows are
  # Jan 5, Feb 5, Mar 5. The spread heuristic prefers May 1-3 (span 2 days vs 59) and does it silently.
  test "monthly same-day rows on a month-first statement keep month-first dates" do
    draft = extract([
      "Opening balance 100.00",
      "01/05/2025 Transfer in +10.00",
      "02/05/2025 Transfer in +10.00",
      "03/05/2025 Transfer in +10.00",
      "Closing balance 130.00"
    ], "USD")
    assert_equal ["2025-01-05", "2025-02-05", "2025-03-05"], draft.rows.map { |row| row["booked_on"] },
      "warnings: #{draft.actionable_warnings.inspect} auto_importable=#{draft.auto_importable?}"
  end

  # Mirror: a GBP statement, rows on 5 Jan, 5 Feb, 5 Mar (day-first) are read month-first May 1-3.
  test "monthly same-day rows on a day-first statement keep day-first dates" do
    draft = extract([
      "Opening balance 100.00",
      "05/01/2025 Standing order -10.00",
      "05/02/2025 Standing order -10.00",
      "05/03/2025 Standing order -10.00",
      "Closing balance 70.00"
    ], "GBP")
    assert_equal ["2025-01-05", "2025-02-05", "2025-03-05"], draft.rows.map { |row| row["booked_on"] },
      "warnings: #{draft.actionable_warnings.inspect} auto_importable=#{draft.auto_importable?}"
  end

  # Whatever order is chosen, a guess must never auto-import.
  test "a span-decided order never imports unseen" do
    draft = extract([
      "Opening balance 100.00",
      "01/05/2025 Transfer in +10.00",
      "02/05/2025 Transfer in +10.00",
      "03/05/2025 Transfer in +10.00",
      "Closing balance 130.00"
    ], "USD")
    refute draft.auto_importable?, "rows #{draft.rows.map { |row| row["booked_on"] }} imported without review"
  end

  # A US statement (month-first proven by its period) whose row description quotes a day-first
  # foreign reference date. Before 24bb221f it extracted; now the whole PDF is refused.
  test "a day-first date inside a description does not refuse a month-first statement" do
    draft = extract([
      "Statement Period: 10/01/2025 - 10/31/2025",
      "Opening balance 100.00",
      "10/05 Hotel Paris ref 25/09/2025 -50.00",
      "Closing balance 50.00"
    ], "USD")
    assert_equal ["2025-10-05"], draft.rows.map { |row| row["booked_on"] }
  end

  # Fully inverted signs on a bank statement still "reconcile" because either direction is accepted.
  test "a bank statement whose every sign is inverted is not auto imported" do
    draft = extract([
      "Statement Period: 10/01/2025 - 10/31/2025",
      "Beginning balance 1,000.00",
      "10/05 Salary -500.00",
      "10/20 Coffee +4.50",
      "Ending balance 1,495.50"
    ], "USD")
    refute draft.auto_importable?, "inverted rows #{draft.rows.map { |row| row["amount"] }} auto import"
  end

  # Amounts and balance checks for well-formed statements must be exact (BigDecimal, no float drift).
  test "reconciliation is exact for many cent amounts" do
    rows = (1..9).map { |day| "10/0#{day} Item -0.10" }
    draft = extract(["Statement Period: 10/01/2025 - 10/31/2025", "Opening balance 1.00", *rows, "Closing balance 0.10"], "USD")
    assert draft.auto_importable?, draft.actionable_warnings.inspect
    off = extract(["Statement Period: 10/01/2025 - 10/31/2025", "Opening balance 1.00", *rows, "Closing balance 0.11"], "USD", name: "b")
    refute off.auto_importable?
  end

  private

  def extract(lines, currency, name: "a")
    user = create(:user)
    Finance::Profile.create!(user: user, currency: currency)
    io = StringIO.new(finance_statement_pdf(lines + ["#{name} #{SecureRandom.hex(4)}"]))
    io.define_singleton_method(:original_filename) { "statement.pdf" }
    Finance::PdfStatementExtractor.new(user: user, file: io, currency: currency).call
  end
end
