require "pdf/reader"
require "stringio"
require "digest"
require "timeout"
require "bigdecimal"

module Finance
  class PdfStatementExtractor
    ImportError = StatementImporter::ImportError
    class ExtractionTimeout < StandardError; end

    MAX_BYTES = 2 * 1024 * 1024
    MAX_PAGES = 20
    MAX_ROWS = StatementDraft::MAX_ROWS
    MAX_TEXT_BYTES = 512 * 1024
    TIMEOUT_SECONDS = 12
    # Always shown on the review page. They are advice about every PDF, not a sign
    # that something specific went wrong, so they never block automatic import.
    GENERIC_NOTICES = [
      "PDF layouts vary. Only date-prefixed lines are extracted; wrapped descriptions, continuation lines, and other layouts may be omitted. Compare every row, transaction count, and totals with the original statement before confirming.",
      "Positive means money in; negative means money out. Unsigned amounts and multiple amount columns are left blank instead of guessing. Verify every debit/credit direction."
    ].freeze

    def self.localized_warning(warning)
      index = GENERIC_NOTICES.index(warning)
      index ? I18n.t("billie.backend.pdf_generic_#{index + 1}") : warning
    end
    DATE_TOKEN = '(?:\d{4}-\d{2}-\d{2}|\d{1,2}/\d{1,2}(?:/\d{4})?)'
    NUMBER_TOKEN = '(?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2}'
    MONEY_TOKEN = "(?:\\(\\s*[$£€¥]?#{NUMBER_TOKEN}\\s*\\)|[+-]?\\s*[$£€¥]?\\s*#{NUMBER_TOKEN}|[$£€¥]\\s*[+-]?#{NUMBER_TOKEN})(?:\\s*(?:DR|CR|[+-]))?"
    # "Ending balance $1,234.56", "Closing balance: (50.00)", "Ending balance 10/31/2025 1,234.56 CR".
    # Only ending/closing balances count; a credit card's "new balance" is money owed, not cash.
    CLOSING_BALANCE = /\b(?:ending|closing)\s+balance\b[^\d()+-]*?(?<amount>[-+]?\(?\s*[$£€¥]?\s*[-+]?#{NUMBER_TOKEN}\)?)(?:\s*(?<mark>CR|DR)\b)?/i
    DATE_PREFIX = /\A(?<date>#{DATE_TOKEN})\s+(?<rest>.+)\z/
    TRAILING_MONEY = /(?<!\S)(?<token>#{MONEY_TOKEN})\s*\z/i
    # Balances used to check that the extracted rows are complete (PWA-105). A card's "previous" and "new"
    # balance count here, unlike CLOSING_BALANCE, because only the change between them is compared.
    OPENING_BALANCE = /\b(?:(?:beginning|opening|starting|previous)\s+balance|balance\s+(?:brought\s+)?forward)\b[^\d()+-]*?(?<amount>[-+]?\(?\s*[$£€¥]?\s*[-+]?#{NUMBER_TOKEN}\)?)(?:\s*(?<mark>CR|DR)\b)?/i
    END_BALANCE = /\b(?:ending|closing|new)\s+balance\b[^\d()+-]*?(?<amount>[-+]?\(?\s*[$£€¥]?\s*[-+]?#{NUMBER_TOKEN}\)?)(?:\s*(?<mark>CR|DR)\b)?/i
    # Slash dates are day-first or month-first depending on the issuer (PWA-098). The order is
    # inferred per statement; when nothing in the statement decides it, this currency hint picks the
    # order shown for review and the draft is flagged so it never imports without a person.
    MONTH_FIRST_CURRENCIES = %w[USD CAD].freeze
    SLASH_PAIR = %r{\A(\d{1,2})/(\d{1,2})(?:/(\d{4}))?\z}
    FULL_SLASH_DATE = %r{(?<![\d/])\d{1,2}/\d{1,2}/\d{4}(?![\d/])}
    PERIOD_LABEL_PREFIX = /\A(?:statement\s+(?:period|date)|billing\s+(?:period|cycle)|closing\s+date|period\s+(?:ending|covered)|for\s+the\s+period|(?:through|thru|ending))\b[\s:.-]*/i
    PERIOD_RANGE = /\A#{DATE_TOKEN}\s*(?:through|thru|to|[-–—])\s*#{DATE_TOKEN}\z/io
    PERIOD_DATE_LINE = /\A#{DATE_TOKEN}\z/o
    SUMMARY_DESCRIPTION = /\A(?:(?:beginning|opening|ending|closing|available|current|previous)\s+(?:daily\s+)?balance|balance\s+(?:forward|brought forward)|total\s+(?:credits|debits|deposits|withdrawals|payments))\b/i

    # `year` is an optional override. Normally the year is detected from the PDF.
    def initialize(user:, file:, currency: "USD", year: nil)
      @user = user
      @file = file
      @currency = currency.to_s.strip.upcase
      @year = if year.present?
        Integer(year.to_s, 10)
      end
      raise ArgumentError if @year && !@year.between?(1900, 2100)
    rescue ArgumentError, TypeError
      raise ImportError, I18n.t("billie.backend.pdf_invalid_year")
    end

    def call
      raise ImportError, I18n.t("billie.backend.choose_pdf") unless @file.respond_to?(:read)
      raise ImportError, I18n.t("billie.backend.unsupported_currency") unless Profile::CURRENCIES.include?(@currency)

      filename = @file.respond_to?(:original_filename) ? @file.original_filename.to_s : "statement.pdf"
      filename = File.basename(filename.tr("\\", "/"))
      unless File.extname(filename).downcase == ".pdf" && filename.length <= 255
        raise ImportError, I18n.t("billie.backend.pdf_filename_limit")
      end
      @file.rewind if @file.respond_to?(:rewind)
      raw = @file.read(MAX_BYTES + 1)
      raise ImportError, I18n.t("billie.backend.pdf_empty") if raw.blank?
      raise ImportError, I18n.t("billie.backend.pdf_size_limit") if raw.bytesize > MAX_BYTES
      raise ImportError, I18n.t("billie.backend.pdf_not_readable") unless raw.b.start_with?("%PDF-".b)

      checksum = Digest::SHA256.hexdigest(raw)
      if Statement.exists?(user_id: @user.id, sha256: checksum)
        raise ImportError, I18n.t("billie.backend.statement_duplicate")
      end

      rows, warnings = read_document(raw)

      persist_draft(filename, checksum, rows, warnings)
    rescue ExtractionTimeout
      raise ImportError, I18n.t("billie.backend.pdf_timeout")
    rescue PDF::Reader::EncryptedPDFError
      raise ImportError, I18n.t("billie.backend.pdf_encrypted")
    rescue PDF::Reader::MalformedPDFError, PDF::Reader::UnsupportedFeatureError, Zlib::Error, EOFError
      raise ImportError, I18n.t("billie.backend.pdf_unreadable")
    rescue ActiveRecord::RecordInvalid => error
      raise ImportError, I18n.t("billie.backend.pdf_prepare_failed", errors: error.record.errors.full_messages.join(", "))
    end

    # The website submits edited text only after the person has reviewed it locally.
    def from_browser_text(text:, filename:, checksum:)
      unless text.is_a?(String) && text.valid_encoding? && text.bytesize.between?(1, MAX_TEXT_BYTES) &&
          filename.is_a?(String) && filename.length.between?(1, 255) && checksum.is_a?(String) && /\A[0-9a-f]{64}\z/.match?(checksum)
        raise ImportError, I18n.t("billie.browser_ocr.failure")
      end
      rows, warnings = extract_rows(text)
      raise ImportError, I18n.t("billie.backend.pdf_no_rows") if rows.empty?
      persist_draft(File.basename(filename.tr("\\", "/")), checksum, rows, warnings)
    rescue ActiveRecord::RecordInvalid
      raise ImportError, I18n.t("billie.browser_ocr.failure")
    end

    private

    def persist_draft(filename, checksum, rows, warnings)
      @user.with_lock do
        raise ImportError, I18n.t("billie.backend.statement_duplicate") if Statement.exists?(user_id: @user.id, sha256: checksum)
        profile = Profile.find_or_create_by!(user_id: @user.id) { |record| record.currency = @currency }
        if profile.currency != @currency
          raise ImportError, I18n.t("billie.backend.currency_mismatch", currency: profile.currency)
        end
        # Parsed drafts contain personal financial data too. Remove expired
        # drafts whenever this account starts a new PDF review.
        StatementDraft.where(user_id: @user.id).where("expires_at <= ?", Time.current).delete_all
        StatementDraft.create!(user: @user, filename: filename, sha256: checksum, currency: @currency,
          rows: rows, warnings: warnings, expires_at: 30.minutes.from_now,
          closing_balance: @closing_balance, closing_balance_on: @closing_balance_on,
          account_identity: (@account_identity || {}).slice(:bank_name, :account_key, :account_last4, :account_kind, :account_name),
          bank_account: (@user.finance_bank_accounts.find_by(identity_key: @account_identity[:account_key]) if @account_identity&.dig(:account_key)),
          balance_observed_on: @balance_observed_on)
      end
    end

    def read_document(raw)
      # A small file can inflate to gigabytes before the timeout can help (docs/qa/ocr/DEFECTS.md D-02).
      raise ImportError, I18n.t("billie.backend.pdf_unreadable") unless PdfInflateGuard.within_limit?(raw)
      Timeout.timeout(TIMEOUT_SECONDS, ExtractionTimeout) { parse_document(raw) }
    rescue ImportError, ExtractionTimeout, PDF::Reader::EncryptedPDFError
      raise
    rescue
      # The PDF library can raise lower-level errors for unsupported fonts,
      # invalid encodings, or malformed object structures. Do not expose file
      # contents or parser internals in the upload response.
      raise ImportError, I18n.t("billie.backend.pdf_unreadable")
    end

    def parse_document(raw)
      reader = PDF::Reader.new(StringIO.new(raw))
      if reader.objects.encrypted?
        raise ImportError, I18n.t("billie.backend.pdf_encrypted")
      end
      unless reader.page_count.between?(1, MAX_PAGES)
        raise ImportError, I18n.t("billie.backend.pdf_page_limit", count: MAX_PAGES)
      end
      texts = []
      total_bytes = 0
      reader.page_count.times do |index|
        text = reader.page(index + 1).text.to_s
        total_bytes += text.bytesize
        if total_bytes > MAX_TEXT_BYTES
          raise ImportError, I18n.t("billie.backend.pdf_text_limit")
        end
        texts << text
      end
      if texts.all?(&:blank?)
        raise ImportError, I18n.t("billie.backend.pdf_no_text")
      end
      rows, warnings = extract_rows(texts.join("\n"))
      if rows.empty?
        raise ImportError, I18n.t("billie.backend.pdf_no_rows")
      end
      if texts.any?(&:blank?)
        warnings << I18n.t("billie.backend.pdf_blank_pages")
      end
      [rows, warnings]
    end

    def extract_rows(text)
      rows = []
      warnings = [
        *GENERIC_NOTICES
      ]
      normalized_text = text.encode("UTF-8", invalid: :replace, undef: :replace)
        .tr("\u00A0\u2212", " -").gsub(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/, "")
      @date_order, date_order_ambiguous, conflicting_reference_date = detect_date_order(normalized_text)
      @resolver = StatementYearResolver.new(normalized_text, order: @date_order)
      @account_identity = StatementAccountIdentity.from_pdf(text: normalized_text)
      @closing_balance = detect_closing_balance(normalized_text)
      @closing_balance_on = (@closing_balance && @resolver.confident?) ? @resolver.end_date : nil
      normalized_text.each_line do |line|
        match = DATE_PREFIX.match(line.strip)
        next unless match
        date_text = match[:date]
        rest = match[:rest].strip
        next if PERIOD_RANGE.match?(line.strip)
        if SUMMARY_DESCRIPTION.match?(rest)
          warnings << I18n.t("billie.backend.pdf_skipped_balance")
          next
        end
        raise ImportError, I18n.t("billie.backend.pdf_candidate_limit", count: MAX_ROWS) if rows.length >= MAX_ROWS

        number = rows.length + 1
        booked_on = parse_date(date_text, number)
        if (second_date = /\A#{DATE_TOKEN}\s+/o.match(rest))
          rest = rest[second_date.end(0)..].strip
          warnings << I18n.t("billie.backend.pdf_row_two_dates", row: number)
        end
        tokens = []
        while (amount_match = TRAILING_MONEY.match(rest)) && tokens.length < 4
          tokens.unshift(amount_match[:token].strip)
          rest = rest[0...amount_match.begin(:token)].strip
        end

        amount = ""
        if tokens.length == 1
          amount, warning = signed_amount(tokens.first)
          warnings << I18n.t("billie.backend.pdf_row_warning", row: number, warning: warning) if warning
        elsif tokens.length > 1
          warnings << I18n.t("billie.backend.pdf_row_multiple_amounts", row: number)
        else
          warnings << I18n.t("billie.backend.pdf_row_no_amount", row: number)
        end
        if rest.empty?
          rest = "Transaction - verify description"
          warnings << I18n.t("billie.backend.pdf_row_no_description", row: number)
        elsif rest.length > 500
          rest = rest[0, 500]
          warnings << I18n.t("billie.backend.pdf_row_shortened_description", row: number)
        end
        rows << {"booked_on" => booked_on.iso8601, "description" => rest, "amount" => amount}
      end
      if date_order_ambiguous
        warnings << I18n.t("billie.backend.pdf_date_order_assumed_#{@date_order}", date: date_order_ambiguous)
      end
      if conflicting_reference_date
        warnings << I18n.t("billie.backend.pdf_date_order_apparent_conflict", date: conflicting_reference_date)
      end
      reconciliation = reconciliation_warning(normalized_text, rows)
      warnings << reconciliation if reconciliation
      if @used_partial_dates
        if @year
          warnings << I18n.t("billie.backend.pdf_assumed_year", year: @year)
        elsif !@resolver.confident?
          warnings << I18n.t("billie.backend.pdf_uncertain_year", date: @resolver.end_date.iso8601)
        end
      end
      warnings = warnings.uniq
      @balance_observed_on = @resolver.confident? ? @resolver.end_date : rows.map { |row| Date.iso8601(row["booked_on"]) }.max
      if warnings.length > 1_000
        warnings = warnings.first(999) + [I18n.t("billie.backend.pdf_warning_limit")]
      end
      [rows, warnings]
    end

    # The statement's closing balance, or nil when none is found or the PDF disagrees with itself
    # (for example several accounts in one file).
    def detect_closing_balance(text)
      found = text.each_line.filter_map do |line|
        match = CLOSING_BALANCE.match(line.gsub(/#{DATE_TOKEN}/o, " "))
        next unless match
        token = match[:amount]
        negative = token.include?("(") || token.include?("-") || match[:mark].to_s.casecmp?("DR")
        number = BigDecimal(token.gsub(/[^\d.]/, ""))
        negative ? -number : number
      end
      (found.uniq.length == 1 && found.first.abs < 10**13) ? found.first : nil
    end

    def parse_date(value, number)
      date = if value.include?("-")
        Date.strptime(value, "%Y-%m-%d")
      else
        first, second, year = SLASH_PAIR.match(value).captures
        month, day = (@date_order == :dmy) ? [second.to_i, first.to_i] : [first.to_i, second.to_i]
        if year.nil?
          @used_partial_dates = true
          year = @year || @resolver.year_for(month, day)
          raise ArgumentError unless year
        end
        Date.new(year.to_i, month, day)
      end
      raise ArgumentError unless date.year.between?(1900, 2100)
      date
    rescue ArgumentError
      raise ImportError, I18n.t("billie.backend.pdf_invalid_row_date", row: number)
    end

    # Only booked-on dates and statement-period dates can prove the order. Other dates can
    # prompt review, but may be unrelated references printed in a different format.
    def detect_date_order(text)
      lines = text.lines.map(&:strip)
      dates = lines.each_with_index.flat_map do |line, index|
        if (label = PERIOD_LABEL_PREFIX.match(line))
          period = label.post_match
          following = lines[index + 1].to_s
          if period.empty? && (PERIOD_RANGE.match?(following) || PERIOD_DATE_LINE.match?(following))
            period = following
          end
          period.scan(FULL_SLASH_DATE)
        elsif PERIOD_RANGE.match?(line)
          line.scan(FULL_SLASH_DATE)
        elsif (row = DATE_PREFIX.match(line)) && !SUMMARY_DESCRIPTION.match?(row[:rest].strip)
          [row[:date]]
        else
          []
        end
      end
      pairs = dates.filter_map { |date| slash_pair(date) }
      day_first = pairs.find { |pair| unambiguous_order(pair) == :dmy }
      month_first = pairs.find { |pair| unambiguous_order(pair) == :mdy }
      if day_first && month_first
        raise ImportError, I18n.t("billie.backend.pdf_date_order_conflict",
          first: day_first.join("/"), second: month_first.join("/"))
      end
      proven_order = unambiguous_order(day_first || month_first) if day_first || month_first
      order = proven_order || (MONTH_FIRST_CURRENCIES.include?(@currency) ? :mdy : :dmy)
      ambiguous = pairs.find { |first, second| first != second && first.between?(1, 12) && second.between?(1, 12) } unless proven_order
      opposite_order = order == :mdy ? :dmy : :mdy
      conflicting_reference = text.scan(FULL_SLASH_DATE).find do |date|
        unambiguous_order(slash_pair(date)) == opposite_order
      end
      [order, ambiguous&.join("/"), conflicting_reference]
    end

    def slash_pair(date)
      SLASH_PAIR.match(date)&.captures&.first(2)&.map(&:to_i)
    end

    def unambiguous_order(pair)
      first, second = pair
      return :dmy if first.between?(13, 31) && second.between?(1, 12)
      :mdy if second.between?(13, 31) && first.between?(1, 12)
    end

    # nil when the rows reconcile with the statement's opening and ending balance; otherwise the
    # actionable warning that keeps the draft out of automatic import (PWA-105). A card statement
    # shows what is owed, so either direction of the change is accepted.
    def reconciliation_warning(text, rows)
      return nil if rows.empty? || rows.any? { |row| row["amount"].blank? }
      opening = unique_balance(text, OPENING_BALANCE)
      ending = unique_balance(text, END_BALANCE)
      return I18n.t("billie.backend.pdf_not_reconciled") unless opening && ending
      total = rows.sum { |row| BigDecimal(row["amount"]) }
      return nil if opening + total == ending || opening - total == ending
      I18n.t("billie.backend.pdf_rows_do_not_reconcile", total: total.to_s("F"), change: (ending - opening).to_s("F"))
    end

    def unique_balance(text, pattern)
      found = text.each_line.filter_map do |line|
        match = pattern.match(line.gsub(/#{DATE_TOKEN}/o, " "))
        next unless match
        token = match[:amount]
        negative = token.include?("(") || token.include?("-") || match[:mark].to_s.casecmp?("DR")
        number = BigDecimal(token.gsub(/[^\d.]/, ""))
        negative ? -number : number
      end
      (found.uniq.length == 1 && found.first.abs < 10**13) ? found.first : nil
    end

    def signed_amount(token)
      value = token.delete(" \t\r\n")
      symbol = value[/[$£€¥]/]
      symbol_currencies = {"$" => %w[USD CAD AUD NZD SGD HKD], "£" => ["GBP"], "€" => ["EUR"], "¥" => %w[JPY CNY]}
      if symbol && !symbol_currencies.fetch(symbol).include?(@currency)
        return ["", I18n.t("billie.backend.pdf_amount_currency", currency: @currency)]
      end
      negative = value.start_with?("(", "-") || value.end_with?("DR", "dr", "-") || /\A[$£€¥]-/.match?(value)
      positive = value.start_with?("+") || value.end_with?("CR", "cr", "+") || /\A[$£€¥]\+/.match?(value)
      if negative && positive
        return ["", I18n.t("billie.backend.pdf_amount_markers")]
      end
      unless negative || positive
        return ["", I18n.t("billie.backend.pdf_amount_unsigned")]
      end
      number = BigDecimal(value.gsub(/[()$£€¥,+-]|DR|CR/i, ""))
      return ["", I18n.t("billie.backend.pdf_amount_limit")] if number.abs >= 10**13
      whole, fraction = number.to_s("F").split(".")
      sign = negative ? "-" : "+"
      ["#{sign}#{whole}.#{fraction.to_s.ljust(2, "0")}", nil]
    rescue ArgumentError
      ["", I18n.t("billie.backend.pdf_amount_unreadable")]
    end
  end
end
