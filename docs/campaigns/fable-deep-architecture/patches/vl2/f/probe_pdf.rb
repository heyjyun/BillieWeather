require "bigdecimal"; require "date"; require "i18n"; require "active_support/all"
module Finance; class StatementImporter; class ImportError < StandardError; end; end; class StatementDraft; MAX_ROWS = 5000; end
  class StatementAccountIdentity; def self.from_pdf(text:) = nil; end; end
load "app/services/finance/statement_year_resolver.rb"; load "app/services/finance/pdf_statement_extractor.rb"
I18n.backend.store_translations(:en, billie: {backend: Hash.new})
def run(cur, lines)
  x = Finance::PdfStatementExtractor.new(user: nil, file: nil, currency: cur)
  rows, warns = x.send(:extract_rows, lines.join("\n"))
  [rows.map { |r| r["booked_on"] }, (warns - Finance::PdfStatementExtractor::GENERIC_NOTICES).map { |w| w[/pdf_\w+|\A.{0,60}/] }]
rescue => e
  [:raised, e.message[0, 80]]
end
p usd_monthly: run("USD", ["Opening balance 100.00", "01/05/2025 Transfer in +10.00", "02/05/2025 Transfer in +10.00", "03/05/2025 Transfer in +10.00", "Closing balance 130.00"])
p gbp_monthly: run("GBP", ["Opening balance 100.00", "05/01/2025 SO -10.00", "05/02/2025 SO -10.00", "05/03/2025 SO -10.00", "Closing balance 70.00"])
p desc_date: run("USD", ["Statement Period: 10/01/2025 - 10/31/2025", "Opening balance 100.00", "10/05 Hotel ref 25/09/2025 -50.00", "Closing balance 50.00"])
p inverted: run("USD", ["Statement Period: 10/01/2025 - 10/31/2025", "Beginning balance 1,000.00", "10/05 Salary -500.00", "10/20 Coffee +4.50", "Ending balance 1,495.50"])
p eur_ambig: run("EUR", ["Opening balance 100.00", "03/04/2025 X -1.00", "Closing balance 99.00"])
p us_old_accept: run("USD", ["Statement Period: 10/01/2025 - 10/31/2025", "10/05 Coffee -4.50", "10/20 Salary +1,000.00"])
p printed_footer: run("USD", ["Statement Period: 10/01/2025 - 10/31/2025", "Opening balance 10.00", "10/05 Coffee -4.50", "Closing balance 5.50", "Printed 25/11/2025 page 1"])
p cr_dr: run("GBP", ["Statement period 01/03/2025 to 31/03/2025", "Balance brought forward 100.00 CR", "03/03/2025 X -12.50", "Closing balance 87.50 CR"])
p overdrawn: run("GBP", ["Statement period 01/03/2025 to 31/03/2025", "Opening balance 10.00", "03/03/2025 X -20.00", "Closing balance 10.00 DR"])
p iso_mixed: run("USD", ["Opening balance 10.00", "2025-03-04 X -1.00", "Closing balance 9.00"])
p year_span_dec: run("GBP", ["Opening balance 100.00", "28/12/2025 A -1.00", "03/01/2026 B -1.00", "Closing balance 98.00"])
