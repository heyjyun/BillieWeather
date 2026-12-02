require "test_helper"
require "stringio"
require_relative "../../support/finance_pdf_fixture"

# PDF decompression limits for receipt and statement text extraction (docs/qa/ocr/DEFECTS.md D-02).
# Synthetic PDFs only, built in memory as in docs/qa/ocr/scripts/pdf-inflate-bomb.rb.
class Finance::PdfInflateGuardTest < ActiveSupport::TestCase
  include FinancePdfFixture

  # One page whose content stream is `megabytes` of zeros, deflated (about 1000:1).
  def inflate_bomb(megabytes, image: false)
    stream = Zlib::Deflate.deflate("\0" * (megabytes * 1024 * 1024), 9)
    subtype = image ? " /Type /XObject /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceGray" : ""
    build_pdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>",
      "<< /Length #{stream.bytesize} /Filter /FlateDecode#{subtype} >>\nstream\n".b + stream.b + "\nendstream".b
    ])
  end

  # A text PDF whose content stream is Flate-compressed, as real exports are.
  def compressed_text_pdf(lines)
    content = +"BT\n/F1 10 Tf\n40 750 Td\n14 TL\n"
    lines.each { |line| content << "(#{line}) Tj\nT*\n" }
    content << "ET\n"
    stream = Zlib::Deflate.deflate(content)
    build_pdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
      "<< /Length #{stream.bytesize} /Filter /FlateDecode >>\nstream\n".b + stream.b + "\nendstream".b,
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"
    ])
  end

  def build_pdf(objects)
    pdf = +"%PDF-1.4\n".b
    offsets = objects.each_with_index.map do |body, index|
      offset = pdf.bytesize
      pdf << "#{index + 1} 0 obj\n".b << body.b << "\nendobj\n".b
      offset
    end
    xref = pdf.bytesize
    pdf << "xref\n0 #{objects.size + 1}\n0000000000 65535 f \n".b
    offsets.each { |offset| pdf << format("%010d 00000 n \n", offset).b }
    pdf << "trailer << /Size #{objects.size + 1} /Root 1 0 R >>\nstartxref\n#{xref}\n%%EOF".b
  end

  def elapsed
    started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
    result = yield
    [result, Process.clock_gettime(Process::CLOCK_MONOTONIC) - started]
  end

  test "ordinary and compressed text PDFs are within the limit" do
    assert Finance::PdfInflateGuard.within_limit?(finance_statement_pdf(["2026-11-01 Test -1.00"]))
    pdf = compressed_text_pdf(["SYNTHETIC CAFE", "TOTAL 4.50"])
    assert_includes pdf, "/FlateDecode"
    assert Finance::PdfInflateGuard.within_limit?(pdf)
    assert_includes PDF::Reader.new(StringIO.new(pdf)).page(1).text, "TOTAL 4.50"
  end

  test "an inflate bomb is refused quickly without inflating it all" do
    pdf = inflate_bomb(64)
    assert_operator pdf.bytesize, :<, 200_000
    result, seconds = elapsed { Finance::PdfInflateGuard.within_limit?(pdf) }
    refute result
    assert_operator seconds, :<, 3
    assert Finance::PdfInflateGuard.within_limit?(inflate_bomb(1))
    refute Finance::PdfInflateGuard.within_limit?(inflate_bomb(1), limit: 512 * 1024)
  end

  test "image streams do not count toward the limit" do
    assert Finance::PdfInflateGuard.within_limit?(inflate_bomb(64, image: true))
  end

  test "a receipt PDF bomb is stored as text unavailable instead of burning CPU" do
    user = create(:onboarded_user)
    pdf = inflate_bomb(200)
    result, seconds = elapsed do
      Finance::ReceiptIngestion.call(user: user, source: "upload", file: {bytes: pdf, filename: "bomb.pdf", content_type: "application/pdf"})
    end
    assert result.created
    assert_includes result.receipt.issues, "text_unavailable"
    assert_nil result.receipt.extraction_engine
    assert_operator seconds, :<, 10
  end

  test "receipt PDF text extraction still works and stops at its time limit" do
    user = create(:onboarded_user)
    ingestion = Finance::ReceiptIngestion.new(user: user, source: "upload")
    assert_includes ingestion.send(:pdf_text, compressed_text_pdf(["SYNTHETIC CAFE", "TOTAL 4.50"])), "TOTAL 4.50"
    slow = Object.new
    slow.define_singleton_method(:pages) { loop { Math.sqrt(2) } }
    refute PDF::Reader.singleton_class.method_defined?(:new, false)
    PDF::Reader.define_singleton_method(:new) { |*| slow }
    begin
      result, seconds = elapsed { ingestion.send(:pdf_text, compressed_text_pdf(["TOTAL 4.50"]), seconds: 0.5) }
    ensure
      PDF::Reader.singleton_class.send(:remove_method, :new)
    end
    assert_nil result
    assert_operator seconds, :<, 5
  end

  test "a statement PDF bomb gets the existing unreadable message" do
    user = create(:user)
    Finance::Profile.create!(user: user, currency: "USD")
    pdf = inflate_bomb(200)
    assert_operator pdf.bytesize, :<=, Finance::PdfStatementExtractor::MAX_BYTES
    file = Rack::Test::UploadedFile.new(StringIO.new(pdf), "application/pdf", original_filename: "statement.pdf")
    error, seconds = elapsed do
      assert_raises(Finance::PdfStatementExtractor::ImportError) { Finance::PdfStatementExtractor.new(user: user, file: file, currency: "USD").call }
    end
    assert_equal I18n.t("billie.backend.pdf_unreadable"), error.message
    assert_operator seconds, :<, 10
  end
end
