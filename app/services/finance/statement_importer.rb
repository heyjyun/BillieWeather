require "csv"
require "digest"
require "bigdecimal"

module Finance
  class StatementImporter
    class ImportError < StandardError; end

    class DateColumnRequired < ImportError
      attr_reader :date_columns

      def initialize(date_columns)
        @date_columns = date_columns
        super(I18n.t("billie.backend.invalid_date_column"))
      end
    end

    attr_reader :date_column_used

    # Rows of this file already stored from another file (skipped) and possible duplicates kept for review.
    def duplicates_skipped = @duplicates_skipped.to_i
    def duplicates_flagged = @duplicates_flagged.to_i

    # True when this call only filled in missing account/balance details on a statement that
    # was already imported, instead of importing anything new.
    def refreshed?
      !!@refreshed
    end

    MAX_BYTES = 2 * 1024 * 1024
    MAX_ROWS = 5_000
    DATE_COLUMN_PRIORITY = ["transaction date", "date", "post date", "posting date", "posted date", "booked on", "booking date"].freeze
    # Optional. Read only to find the closing balance; never required, and a column that
    # cannot be read is ignored rather than failing the import.
    # "closing balance" is the name used throughout the app; banks also print "ending balance", so it is accepted too.
    BALANCE_HEADERS = ["closing balance", "ending balance", "running balance", "balance after", "balance after transaction", "post transaction balance",
      "ledger balance", "current balance", "account balance", "available balance", "balance"].freeze
    HEADER_ALIASES = {
      date: DATE_COLUMN_PRIORITY,
      description: ["description", "transaction description", "details", "memo", "merchant", "payee", "name"],
      amount: ["amount", "transaction amount", "net amount"],
      debit: ["debit", "debit amount", "withdrawal", "withdrawals", "money out"],
      credit: ["credit", "credit amount", "deposit", "deposits", "money in"],
      category: ["category"],
      currency: ["currency", "currency code"],
      type: ["type", "transaction type", "debit credit", "credit debit"]
    }.freeze

    def initialize(user:, file:, currency: "USD", source_sha256: nil, source_filename: nil, date_column: nil, closing_balance: nil, closing_balance_on: nil, bank_account: nil, balance_observed_on: nil, draft: nil, batch: nil)
      @user = user
      # Finance::ImportBatch: one of many statements of one complete import. The batch holds the lock and the
      # per-person context, and runs the follow-up (recategorize, BalanceSync) once when the import is complete.
      @batch = batch
      @file = file
      @currency = currency.to_s.strip.upcase
      @source_sha256 = source_sha256
      @source_filename = source_filename
      @requested_date_column = normalize_header(date_column).presence
      @categorizer = batch ? batch.categorizer : Categorizer.new(user: user)
      @given_closing = closing_balance.nil? ? nil : [closing_balance, closing_balance_on]
      @draft_id = draft&.id
      @given_bank_account = bank_account
      @given_observed_on = balance_observed_on
    end

    # True when the statement was saved but the clean-up after it failed. The import itself succeeded.
    # Recategorizing older Uncategorized rows runs again after the next import; BalanceSync runs again on
    # the next finance page (Finance::BaseController#load_account_balances) and after the next import.
    def follow_up_failed?
      !!@follow_up_failed
    end

    # The clean-up after an import (Finance::ImportBatch#finish! runs the same steps once per batch).
    def self.finish_import!(user)
      Categorizer.recategorize_uncategorized!(user: user)
      BalanceSync.call(user: user)
      # Standing tag rules (Finance::TagRule) are a post-categorization step, deliberately not inside
      # Categorizer#categorize itself (see Finance::TagRule's header comment) — this is the one place
      # every import path (single file or Finance::ImportBatch) already funnels through to re-run
      # automatic classification after new rows land, so freshly imported transactions pick up standing
      # tag rules the same pass newly learned merchant categories do.
      TagRuleApplier.apply!(user: user)
    end

    def call
      statement = import!
      # Runs after the import committed: a failure here must not report the saved import as failed
      # (the person would retry and be told the file was already imported). In a batch it runs once, at the end.
      finish_after_import unless @batch
      statement
    end

    private

    def import!
      raise ImportError, I18n.t("billie.backend.choose_csv") unless @file.respond_to?(:read)
      unless Profile::CURRENCIES.include?(@currency)
        raise ImportError, I18n.t("billie.backend.unsupported_currency")
      end

      filename = @file.respond_to?(:original_filename) ? @file.original_filename.to_s : "statement.csv"
      filename = File.basename(filename.tr("\\", "/"))
      unless %w[.csv .xlsx].include?(File.extname(filename).downcase)
        raise ImportError, I18n.t("billie.backend.require_csv")
      end
      raise ImportError, I18n.t("billie.backend.filename_too_long") if filename.length > 255

      @file.rewind if @file.respond_to?(:rewind)
      raw = @file.read(MAX_BYTES + 1)
      raise ImportError, I18n.t("billie.backend.statement_empty") if raw.blank?
      raise ImportError, I18n.t("billie.backend.statement_size_limit") if raw.bytesize > MAX_BYTES

      checksum = Digest::SHA256.hexdigest(raw)
      if @source_sha256 || @source_filename
        unless @source_sha256.is_a?(String) && /\A[0-9a-f]{64}\z/.match?(@source_sha256) && @source_filename.is_a?(String)
          raise ImportError, I18n.t("billie.backend.source_unverified")
        end
        source_filename = File.basename(@source_filename.tr("\\", "/"))
        unless File.extname(source_filename).downcase == ".pdf" && source_filename.length.between?(1, 255)
          raise ImportError, I18n.t("billie.backend.pdf_filename_unverified")
        end
        checksum = @source_sha256
        filename = source_filename
      end
      raw = StatementWorkbook.csv(raw) if File.extname(filename).downcase == ".xlsx"
      text = raw.dup.force_encoding(Encoding::UTF_8)
      unless text.valid_encoding?
        raise ImportError, I18n.t("billie.backend.csv_encoding")
      end
      raise ImportError, I18n.t("billie.backend.csv_binary") if text.include?("\0")
      text = text.delete_prefix("\uFEFF")
      rows = parse_rows(text)

      # Serialize imports and currency changes for this account, while keeping
      # file parsing outside the database transaction.
      statement = with_user_lock do
        profile = @batch ? @batch.profile_for(@currency) : Profile.find_or_create_by!(user_id: @user.id) { |record| record.currency = @currency }
        if profile.currency != @currency
          raise ImportError, I18n.t("billie.backend.currency_mismatch", currency: profile.currency)
        end
        draft = @user.finance_statement_drafts.active.find(@draft_id) if @draft_id
        if draft
          @account_identity = draft.account_identity.symbolize_keys
          @given_bank_account = draft.bank_account
        end
        if (!@batch || @batch.known_checksum?(checksum)) && (existing = Statement.find_by(user_id: @user.id, sha256: checksum))
          # Uploading the same file again fills in what an earlier import could not read
          # (for example before account or balance columns were recognized). Nothing is
          # imported twice, and details that are already saved are never replaced.
          next refresh_missing_details(existing).tap { draft&.destroy! }
        end

        closing_balance, closing_balance_on = @given_closing || detected_closing_balance
        bank_account = @given_bank_account || BankAccount.resolve(user: @user, identity: @account_identity)
        observed_on = @given_observed_on || rows.map { |row| row[:booked_on] }.max
        # Rows already stored from another file of the same account (an overlapping export, a PDF and a
        # CSV of the same month) are skipped; possible duplicates are kept and listed for review.
        plan = ImportPlan.new(user: @user, rows: rows, bank_account: bank_account, categorizer: @categorizer, batch: @batch)
        @duplicates_skipped = plan.skipped
        @duplicates_flagged = plan.flagged.length
        raise ImportError, I18n.t("billie.backend.statement_all_duplicates", count: plan.skipped) if plan.empty?
        statement = Statement.create!(user: @user, filename: filename, currency: @currency,
          sha256: checksum, transaction_count: plan.rows.length,
          closing_balance: closing_balance, closing_balance_on: closing_balance_on,
          bank_account: bank_account, balance_observed_on: observed_on)
        # Every imported field is validated while parsing above. Bulk inserts
        # avoid thousands of round trips to the external Neon database, while
        # the enclosing transaction keeps every batch atomic.
        plan.insert!(statement)
        draft&.destroy!
        statement
      end
    rescue CSV::MalformedCSVError
      raise ImportError, I18n.t("billie.backend.csv_unreadable")
    rescue ActiveRecord::RecordNotUnique
      raise ImportError, I18n.t("billie.backend.statement_duplicate")
    rescue ActiveRecord::RecordInvalid => error
      raise ImportError, I18n.t("billie.backend.statement_import_failed", errors: error.record.errors.full_messages.join(", "))
    end

    def with_user_lock(&block)
      return @user.with_lock(&block) unless @batch
      @batch.lock!
      yield
    end

    # Clean up older Uncategorized rows with the latest rules and remembered merchants, then the balance.
    # A caller that wraps the import in its own transaction (BatchStatementImport: each file's rows and
    # their categorization together) has not committed yet, so the error goes to it and rolls the file back.
    def finish_after_import
      self.class.finish_import!(@user)
    rescue => error
      raise follow_up_error(error) if ActiveRecord::Base.connection.current_transaction.joinable?
      @follow_up_failed = true
      # The first line of the message only: PostgreSQL puts row values ("Failing row contains") in DETAIL lines.
      Rails.logger.error("Statement import saved; follow-up failed (#{error.class}: #{error.message.to_s.lines.first.to_s.strip.truncate(200)}).")
    end

    # The same messages the import itself reports, for a caller that rolls the file back.
    def follow_up_error(error)
      case error
      when ImportError then error
      when ActiveRecord::RecordNotUnique then ImportError.new(I18n.t("billie.backend.statement_duplicate"))
      when ActiveRecord::RecordInvalid then ImportError.new(I18n.t("billie.backend.statement_import_failed", errors: error.record.errors.full_messages.join(", ")))
      else error
      end
    end

    def refresh_missing_details(existing)
      updates = {}
      if existing.bank_account_id.nil?
        account = @given_bank_account || BankAccount.resolve(user: @user, identity: @account_identity)
        updates[:bank_account] = account if account
      end
      if existing.closing_balance.nil?
        balance, balance_on = @given_closing || detected_closing_balance
        if balance
          updates[:closing_balance] = balance
          updates[:closing_balance_on] = balance_on
        end
      end
      raise ImportError, I18n.t("billie.backend.statement_duplicate") if updates.empty?

      existing.update!(updates)
      @refreshed = true
      existing
    end

    def parse_rows(text)
      csv = CSV.new(text, headers: true, skip_blanks: true)
      first_row = csv.shift
      raise ImportError, I18n.t("billie.backend.csv_require_rows") unless first_row
      normalized_headers = first_row.headers.map { |header| normalize_header(header) }
      if normalized_headers.compact_blank.uniq.length != normalized_headers.compact_blank.length
        raise ImportError, I18n.t("billie.backend.csv_duplicate_headers")
      end
      @columns = HEADER_ALIASES.except(:date).transform_values do |aliases|
        matches = normalized_headers.each_index.select { |index| aliases.include?(normalized_headers[index]) }
        raise ImportError, I18n.t("billie.backend.one_column_only", column: aliases.first) if matches.length > 1
        matches.first
      end
      @columns[:date] = resolve_date_column(first_row.headers, normalized_headers)
      @date_column_used = first_row.headers[@columns[:date]] if @columns[:date]
      has_amount = @columns[:amount] || (@columns[:debit] && @columns[:credit])
      unless @columns[:date] && @columns[:description] && has_amount
        raise ImportError, I18n.t("billie.backend.csv_required_columns")
      end
      if @columns[:amount] && (@columns[:debit] || @columns[:credit])
        raise ImportError, I18n.t("billie.backend.csv_amount_columns")
      end

      balance_header = BALANCE_HEADERS.find { |name| normalized_headers.include?(name) }
      @columns[:balance] = balance_header && normalized_headers.index(balance_header)
      @balance_points = []
      identity_rows = []
      parsed = []
      row = first_row
      line = 2
      while row
        unless row.fields.all? { |field| field.to_s.strip.empty? }
          raise ImportError, I18n.t("billie.backend.statement_row_limit", count: MAX_ROWS) if parsed.length >= MAX_ROWS
          if row.fields.length > first_row.headers.length
            raise ImportError, I18n.t("billie.backend.csv_extra_values", row: line)
          end
          parsed << parse_row(row.fields, line)
          note_balance(parsed.last[:booked_on], value(row.fields, :balance), parsed.length - 1)
          identity_rows << row.fields
        end
        row = csv.shift
        line += 1
      end
      raise ImportError, I18n.t("billie.backend.statement_no_transactions") if parsed.empty?
      @account_identity = StatementAccountIdentity.from_csv(headers: first_row.headers, rows: identity_rows)
      parsed
    end

    def normalize_header(value)
      value.to_s.strip.downcase.gsub(/[_\-\/]+/, " ").gsub(/\s+/, " ")
    end

    def resolve_date_column(headers, normalized_headers)
      matches = normalized_headers.each_index.select { |index| HEADER_ALIASES[:date].include?(normalized_headers[index]) }
      choices = matches.map { |index| headers[index].to_s }
      if @requested_date_column && matches.empty?
        raise ImportError, I18n.t("billie.backend.csv_date_column_missing")
      end
      if @requested_date_column
        selected = matches.find { |index| normalized_headers[index] == @requested_date_column }
        raise DateColumnRequired, choices unless selected
        selected
      else
        # Prefer the transaction's occurrence date consistently across the file.
        # Header order does not affect the selected date column.
        preferred = DATE_COLUMN_PRIORITY.find { |name| normalized_headers.include?(name) }
        normalized_headers.index(preferred) if preferred
      end
    end

    def parse_row(fields, line)
      description = value(fields, :description).strip
      raise ImportError, I18n.t("billie.backend.row_description_required", row: line) if description.empty?
      raise ImportError, I18n.t("billie.backend.row_description_length", row: line) if description.length > 500
      if @columns[:currency] && value(fields, :currency).strip.upcase != @currency
        raise ImportError, I18n.t("billie.backend.row_currency_mismatch", row: line, currency: @currency)
      end

      amount = if @columns[:amount]
        parsed = parse_money(value(fields, :amount), line)
        if @columns[:type]
          type = value(fields, :type).strip.downcase
          case type
          when "debit", "withdrawal", "expense", "dr" then -parsed.abs
          when "credit", "deposit", "income", "cr" then parsed.abs
          when "" then parsed
          else raise ImportError, I18n.t("billie.backend.row_invalid_type", row: line)
          end
        else
          parsed
        end
      else
        debit = parse_money(value(fields, :debit), line, blank_zero: true)
        credit = parse_money(value(fields, :credit), line, blank_zero: true)
        if debit.negative? || credit.negative? || (!debit.zero? && !credit.zero?)
          raise ImportError, I18n.t("billie.backend.row_debit_credit", row: line)
        end
        credit - debit
      end

      category = if @columns[:category] && value(fields, :category).present?
        Category.lookup(@user, value(fields, :category)) || Transaction::UNCATEGORIZED
      else
        @categorizer.categorize(description, amount)
      end
      {booked_on: parse_date(value(fields, :date), line), description: description,
       amount: amount, category: category, tax_review: @categorizer.tree.business?(category), excluded: false,
       file_category: @columns[:category].present? && value(fields, :category).present?}
    end

    def value(fields, name)
      index = @columns[name]
      index ? fields[index].to_s : ""
    end

    def parse_date(raw, line)
      value = raw.strip
      format = if /\A\d{4}-\d{2}-\d{2}\z/.match?(value)
        "%Y-%m-%d"
      elsif /\A\d{1,2}\/\d{1,2}\/\d{4}\z/.match?(value)
        "%m/%d/%Y"
      end
      raise ArgumentError unless format
      date = Date.strptime(value, format)
      raise ArgumentError unless date.year.between?(1900, 2100)
      date
    rescue ArgumentError
      raise ImportError, I18n.t("billie.backend.row_invalid_date", row: line)
    end

    def note_balance(date, raw, index)
      balance = lenient_balance(raw)
      @balance_points << [date, balance, index]
    end

    # A running-balance cell like "1,234.56", "$1,234.56" or "(50.00)"; nil if it is not clearly a number.
    def lenient_balance(raw)
      value = raw.to_s.strip
      return nil if value.empty?
      negative = value.start_with?("(") && value.end_with?(")")
      value = value.delete("()").sub(/\A([+-]?)[$£€¥]/) { Regexp.last_match(1) }.delete(",")
      return nil unless /\A[+-]?\d+(?:\.\d{1,2})?\z/.match?(value)
      number = BigDecimal(value)
      number = -number.abs if negative
      (number.abs < 10**13) ? number : nil
    end

    # The balance on the latest-dated row. When several rows share that date, the file's own
    # order decides: the last of them for oldest-first files, the first for newest-first files.
    def detected_closing_balance
      return [nil, nil] if @balance_points.blank?
      newest_first = @balance_points.first[0] > @balance_points.last[0]
      point = @balance_points.max_by { |date, _balance, index| [date, newest_first ? -index : index] }
      point[1] ? [point[1], point[0]] : [nil, nil]
    end

    def parse_money(raw, line, blank_zero: false)
      value = raw.strip
      return BigDecimal(0) if value.empty? && blank_zero
      if /\A\([^()]+\)\z/.match?(value)
        value = "-#{value[1...-1]}"
      end
      symbol = value[/[$£€¥]/]
      symbol_currencies = {"$" => %w[USD CAD AUD NZD SGD HKD], "£" => ["GBP"], "€" => ["EUR"], "¥" => %w[JPY CNY]}
      if symbol && !symbol_currencies.fetch(symbol).include?(@currency)
        raise ImportError, I18n.t("billie.backend.row_currency_symbol", row: line, currency: @currency)
      end
      value = value.sub(/\A([+-]?)[$£€¥]/) { Regexp.last_match(1) }
      unless /\A[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?\z/.match?(value)
        raise ImportError, I18n.t("billie.backend.row_invalid_money", row: line)
      end
      amount = BigDecimal(value.delete(","))
      if amount.abs >= 10**13
        raise ImportError, I18n.t("billie.backend.row_money_limit", row: line)
      end
      amount
    end
  end
end
