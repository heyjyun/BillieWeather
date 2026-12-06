# Server-side PDF decompression check (Rails pdf-reader, as used by Finance::PdfStatementExtractor and
# Finance::ReceiptIngestion#pdf_text). Builds a synthetic one-page PDF whose content stream is
# INFLATE_MB of zeros, compressed, and measures what pdf-reader does with it. Synthetic only.
#   cd <repo> && bundle exec ruby docs/qa/ocr/scripts/pdf-inflate-bomb.rb [INFLATE_MB]
require "bundler/setup"
require "pdf/reader"
require "zlib"
require "stringio"
mb = Integer(ARGV[0] || 200)
stream = Zlib::Deflate.deflate("\0" * (mb * 1024 * 1024), 9)
objects = [
  "<< /Type /Catalog /Pages 2 0 R >>",
  "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
  "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>",
  "<< /Length #{stream.bytesize} /Filter /FlateDecode >>\nstream\n#{stream.b}\nendstream"
]
pdf = +"%PDF-1.4\n".b
offsets = objects.each_with_index.map { |body, i|
  o = pdf.bytesize
  pdf << "#{i + 1} 0 obj\n".b << body.b << "\nendobj\n".b
  o
}
xref = pdf.bytesize
pdf << "xref\n0 #{objects.size + 1}\n0000000000 65535 f \n".b
offsets.each { |o| pdf << format("%010d 00000 n \n", o).b }
pdf << "trailer << /Size #{objects.size + 1} /Root 1 0 R >>\nstartxref\n#{xref}\n%%EOF".b
rss = -> { `ps -o rss= -p #{Process.pid}`.to_i * 1024 }
before = rss.call
started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
begin
  text = PDF::Reader.new(StringIO.new(pdf)).page(1).text
  outcome = "text #{text.bytesize} bytes"
rescue => e
  outcome = "#{e.class}"
end
puts({file_bytes: pdf.bytesize, inflates_to_mb: mb, ratio: (mb * 1024 * 1024 / pdf.bytesize), seconds: (Process.clock_gettime(Process::CLOCK_MONOTONIC) - started).round(2),
      rss_growth_mb: ((rss.call - before) / 1024 / 1024), outcome: outcome, under_2mb_limit: pdf.bytesize <= 2 * 1024 * 1024}.inspect)
