require "csv"

module Finance
  # Categorized transactions as CSV. Used by the report export and the Transactions page.
  # - UTF-8 with a byte-order mark, so spreadsheet apps read non-English merchant names correctly.
  # - Quoting and escaping are left to Ruby's CSV library.
  # - Text that a spreadsheet would run as a formula is prefixed with an apostrophe.
  #   Amounts are written as plain numbers and are never prefixed.
  class TransactionCsv
    BOM = "﻿".freeze
    HEADERS = ["Date", "Account", "Merchant", "Description", "Category", "Amount", "Currency", "Tax review", "Excluded", "Counted in totals"].freeze
    # =, +, -, @, tab and carriage return (and their full-width forms) start a formula in common spreadsheet apps.
    FORMULA_START = /\A[\s　]*[=+\-@\t\r＝＋－＠]/

    def self.safe_text(value)
      text = value.to_s
      text.match?(FORMULA_START) ? "'#{text}" : text
    end

    # `rows` yields Finance::Report::Row values.
    def self.generate(rows)
      chunks(rows.each_slice(500)).to_a.join
    end

    # The same file in pieces: the byte-order mark and header first, then the lines of each batch of rows.
    # `batches` yields arrays of Finance::Report::Row values (Finance::Report#each_transaction_batch). Lazy: a
    # batch is asked for only when the previous piece has been taken, so the file never exists as a whole here.
    def self.chunks(batches)
      Enumerator.new do |output|
        output << (BOM + CSV.generate_line(HEADERS, encoding: "UTF-8"))
        batches.each do |rows|
          output << rows.each_with_object(+"") { |row, lines| lines << line(row) }
        end
      end
    end

    def self.line(row)
      CSV.generate_line([row.booked_on.iso8601, safe_text(row.account), safe_text(row.merchant), safe_text(row.description),
        safe_text(row.category), row.amount.to_d.to_s("F"), row.currency, row.tax_review, row.excluded, row.counted], encoding: "UTF-8")
    end
    private_class_method :line
  end
end
