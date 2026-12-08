require "bigdecimal"
require "date"
require "json"

module Finance
  # BillieWeather Statement Document, schema "billie-statement/1": the canonical envelope for one statement
  # (docs/campaigns/task-01/CANONICAL-STATEMENT-FORMAT.md). It extends the device-side Financial Data Schema v1
  # (packages/finance-core/src/universal/schema.ts) with the statement-level record and the five evidence layers.
  #
  # NOT WIRED INTO ANY FLOW. Nothing in the importers, controllers or jobs calls it. It is an immutable value object:
  #   * from_h / to_h: string keys, canonical key order, exact decimal strings for money (never Float);
  #   * errors / valid?: strict validation, unknown fields rejected except under `extensions`;
  #   * checks: reconciliation findings by exact arithmetic, never raising;
  #   * from_statement: READ-ONLY export of an existing Finance::Statement (fields the server does not store are absent).
  #
  # Every row keeps five layers apart:
  #   evidence       where the value came from (page/row pointer, raw cells); the original file is referenced by hash
  #   extracted      what the reader took from the evidence, before any interpretation
  #   normalized     the canonical record (ISO dates, signed exact decimals, direction)
  #   interpretation AI/NLP output (category, kind) with the model and lexicon that produced it
  #   corrections    what a person confirmed; wins over every other layer and is never overwritten by re-extraction
  class StatementDocument
    SCHEMA = "billie-statement/1"
    ISO_DATE = /\A\d{4}-\d{2}-\d{2}\z/
    SHA256 = /\A[0-9a-f]{64}\z/
    DECIMAL = /\A-?\d+(?:\.\d+)?\z/

    Error = Data.define(:code, :path)
    # row: 0-based index into rows (nil for statement-level findings). expected/actual: exact decimal strings or values.
    Finding = Data.define(:code, :severity, :row, :expected, :actual, :detail)

    ENVELOPE_KEYS = %w[schema statement rows extensions].freeze
    STATEMENT_KEYS = %w[currency institution account account_type period opening_balance closing_balance row_order declared_row_count source reconciliation].freeze
    INSTITUTION_KEYS = %w[name].freeze
    ACCOUNT_KEYS = %w[key key_scheme last4 kind type].freeze
    PERIOD_KEYS = %w[start end].freeze
    BALANCE_KEYS = %w[amount on sign_frame].freeze
    SOURCE_KEYS = %w[file_sha256 file_name format parser channel].freeze
    PARSER_KEYS = %w[id version].freeze
    RECONCILIATION_KEYS = %w[status difference checked_by].freeze
    ROW_KEYS = %w[evidence extracted normalized interpretation corrections extensions].freeze
    EVIDENCE_KEYS = %w[source_ref raw text].freeze
    SOURCE_REF_KEYS = %w[sheet page row box].freeze
    EXTRACTED_KEYS = %w[transaction_date posting_date description amount currency balance bank_reference pending confidence issues].freeze
    NORMALIZED_KEYS = %w[transaction_date posting_date description merchant amount direction balance currency pending duplicate_key].freeze
    INTERPRETATION_KEYS = %w[category kind kind_hints category_source confidence model lexicon_version].freeze
    MODEL_KEYS = %w[id version].freeze
    CORRECTION_KEYS = %w[value by at].freeze
    CORRECTABLE = %w[transaction_date posting_date description merchant amount category kind].freeze

    ROW_ORDERS = %w[oldest_first newest_first].freeze
    ACCOUNT_KINDS = %w[cash credit unknown].freeze
    KEY_SCHEMES = %w[sha256-v1].freeze
    SIGN_FRAMES = %w[account owed_positive].freeze
    SOURCE_FORMATS = %w[csv tsv xlsx ofx pdf_text pdf_scanned image].freeze
    CHANNELS = %w[website_upload device_upload browser_ocr device_ocr api manual].freeze
    RECONCILIATION_STATUSES = %w[unchecked reconciled difference not_checkable].freeze
    DIRECTIONS = %w[debit credit zero].freeze

    # A row: the five layers as frozen hashes, plus the unconstrained extensions of that row.
    Row = Data.define(:index, :evidence, :extracted, :normalized, :interpretation, :corrections, :extensions) do
      # The value that counts for `field`: a person's correction, else the normalized value, else the extracted one
      # (interpretation fields: correction, else interpretation). nil when no layer has it.
      def effective(field)
        field = field.to_s
        correction = corrections[field]
        return correction["value"] if correction.is_a?(Hash) && correction.key?("value")
        return interpretation[field] if %w[category kind].include?(field)
        return normalized[field] if normalized.key?(field) && !normalized[field].nil?
        extracted[field]
      end
    end

    class << self
      # Builds a document from a Hash (symbol or string keys, e.g. parsed JSON). Never raises on content; call
      # `errors` / `valid?`. Raises ArgumentError only when the argument is not a Hash.
      def from_h(hash)
        raise ArgumentError, "hash_required" unless hash.is_a?(Hash)
        new(deep_stringify(hash))
      end

      def from_json(text)
        from_h(JSON.parse(text))
      rescue JSON::ParserError
        raise ArgumentError, "json_invalid"
      end

      # READ-ONLY export of a stored statement and its transactions. Only SELECTs are issued. What the server does not
      # store (opening balance, period, bank reference, running balance, source_ref, raw cells, confidence of extraction,
      # parser, date/amount corrections) is absent, not invented.
      def from_statement(statement)
        StatementAdapter.call(statement)
      end

      # Continuity between statements of one account (sorted by period start): gap, overlap, and balance discontinuity
      # (previous closing != next opening). Exact arithmetic; never raises.
      def continuity(documents)
        Continuity.call(documents)
      end

      # Exact money helpers (decimal strings <-> BigDecimal / integer minor units).
      def exponent(currency)
        Fx::Registry::UNITS[currency.to_s]
      end

      def decimal(value)
        return nil unless value.is_a?(String) && DECIMAL.match?(value)
        BigDecimal(value)
      end

      # Canonical string for an exact value: exactly `exponent` fraction digits, no "+", no "-0".
      # nil when the value is not an integer number of minor units (it cannot be represented in that currency).
      def format_amount(value, exponent)
        scaled = value * (10**exponent)
        return nil unless scaled == scaled.round
        minor = scaled.to_i
        whole, fraction = minor.abs.divmod(10**exponent)
        text = exponent.zero? ? whole.to_s : "#{whole}.#{fraction.to_s.rjust(exponent, "0")}"
        minor.negative? ? "-#{text}" : text
      end

      def deep_stringify(value)
        case value
        when Hash then value.each_with_object({}) { |(key, item), result| result[key.to_s] = deep_stringify(item) }
        when Array then value.map { |item| deep_stringify(item) }
        when Symbol then value.to_s
        when Date, Time then value.respond_to?(:iso8601) ? value.iso8601 : value.to_s
        else value
        end
      end

      def deep_freeze(value)
        case value
        when Hash then value.each { |key, item| deep_freeze(key); deep_freeze(item) }
        when Array then value.each { |item| deep_freeze(item) }
        end
        value.freeze
      end
    end

    def initialize(data)
      @data = self.class.deep_freeze(data)
      @rows = build_rows
      @errors = Validator.new(self, @data).call.freeze
      @checks = Checks.new(self).call.freeze
      freeze
    end

    # ---- shape --------------------------------------------------------------------------------------------------

    def schema = @data["schema"]

    def statement = (@data["statement"].is_a?(Hash) ? @data["statement"] : {}.freeze)

    def extensions = (@data["extensions"].is_a?(Hash) ? @data["extensions"] : {}.freeze)

    def currency = statement["currency"]

    def exponent = self.class.exponent(currency)

    attr_reader :rows

    # Value at a path of keys, nil when anything on the way is not an object.
    def fetch_path(*keys)
      keys.reduce(@data) { |node, key| node.is_a?(Hash) ? node[key] : (return nil) }
    end

    # Stable JSON-ready Hash: string keys, canonical key order for the known objects, explicit nulls kept, free-form objects
    # (raw, confidence, extensions) in the order given. A deep copy, safe to mutate.
    def to_h
      out = {"schema" => @data["schema"] || SCHEMA}
      out["statement"] = ordered_statement
      out["rows"] = @data["rows"].is_a?(Array) ? @data["rows"].map { |row| ordered_row(row) } : @data["rows"]
      out["extensions"] = @data.fetch("extensions", {})
      @data.each { |key, value| out[key] = value unless out.key?(key) }
      Marshal.load(Marshal.dump(out))
    end

    def to_json(*args) = JSON.generate(to_h, *args)

    def ==(other) = other.is_a?(self.class) && other.to_h == to_h

    alias_method :eql?, :==

    def hash = to_h.hash

    # ---- validation ---------------------------------------------------------------------------------------------

    attr_reader :errors

    def valid? = errors.empty?

    def error_codes = errors.map(&:code).uniq

    # ---- reconciliation checks ----------------------------------------------------------------------------------

    # Structured findings, never raising. Codes: balance_equation_mismatch, balance_equation_not_checkable,
    # running_balance_break, row_count_mismatch, duplicate_key, repeated_bank_reference, date_outside_period,
    # amount_missing. Each has severity :error (arithmetic that does not hold), :review or :info.
    attr_reader :checks

    # "reconciled" / "difference" / "not_checkable" from the balance equation alone.
    def reconciliation_status
      return "difference" if checks.any? { |finding| finding.code == "balance_equation_mismatch" }
      return "not_checkable" if checks.any? { |finding| finding.code == "balance_equation_not_checkable" }
      "reconciled"
    end

    # The balance as signed in the same frame as the rows (account sign: negative is money owed on a card).
    def balance_in_account_sign(name)
      balance = statement[name]
      return nil unless balance.is_a?(Hash)
      amount = self.class.decimal(balance["amount"])
      return nil if amount.nil?
      balance["sign_frame"] == "owed_positive" ? -amount : amount
    end

    # Key two rows share when they are the same purchase seen twice: same date, amount and description as the bank
    # printed it (Finance::DuplicateDetector parity: NFKC, lower case, collapsed spaces).
    def duplicate_key(row)
      date = row.effective("transaction_date")
      amount = row.effective("amount")
      text = row.extracted["description"] || row.normalized["description"]
      return nil if date.nil? || amount.nil? || text.nil?
      "#{date}|#{amount}|#{Finance::DuplicateDetector.description_key(text)}"
    end

    private

    def build_rows
      list = @data["rows"].is_a?(Array) ? @data["rows"] : []
      list.each_with_index.map do |row, index|
        row = {} unless row.is_a?(Hash)
        layer = ->(key) { (row[key].is_a?(Hash) ? row[key] : {}).freeze }
        Row.new(index: index, evidence: layer.("evidence"), extracted: layer.("extracted"), normalized: layer.("normalized"),
          interpretation: layer.("interpretation"), corrections: layer.("corrections"), extensions: layer.("extensions"))
      end.freeze
    end

    def ordered_statement
      value = @data["statement"]
      return value unless value.is_a?(Hash)
      out = order(value, STATEMENT_KEYS)
      out["institution"] = order(out["institution"], INSTITUTION_KEYS) if out["institution"].is_a?(Hash)
      out["account"] = order(out["account"], ACCOUNT_KEYS) if out["account"].is_a?(Hash)
      out["period"] = order(out["period"], PERIOD_KEYS) if out["period"].is_a?(Hash)
      %w[opening_balance closing_balance].each { |key| out[key] = order(out[key], BALANCE_KEYS) if out[key].is_a?(Hash) }
      if out["source"].is_a?(Hash)
        out["source"] = order(out["source"], SOURCE_KEYS)
        out["source"]["parser"] = order(out["source"]["parser"], PARSER_KEYS) if out["source"]["parser"].is_a?(Hash)
      end
      out["reconciliation"] = order(out["reconciliation"], RECONCILIATION_KEYS) if out["reconciliation"].is_a?(Hash)
      out
    end

    def ordered_row(row)
      return row unless row.is_a?(Hash)
      out = order(row, ROW_KEYS)
      {"evidence" => EVIDENCE_KEYS, "extracted" => EXTRACTED_KEYS, "normalized" => NORMALIZED_KEYS, "interpretation" => INTERPRETATION_KEYS}.each do |layer, keys|
        out[layer] = order(out[layer], keys) if out[layer].is_a?(Hash)
      end
      out["evidence"]["source_ref"] = order(out["evidence"]["source_ref"], SOURCE_REF_KEYS) if out["evidence"].is_a?(Hash) && out["evidence"]["source_ref"].is_a?(Hash)
      out["interpretation"]["model"] = order(out["interpretation"]["model"], MODEL_KEYS) if out["interpretation"].is_a?(Hash) && out["interpretation"]["model"].is_a?(Hash)
      if out["corrections"].is_a?(Hash)
        out["corrections"] = out["corrections"].to_h do |field, item|
          [field, item.is_a?(Hash) ? order(item, CORRECTION_KEYS) : item]
        end
      end
      out
    end

    def order(hash, keys)
      return hash unless hash.is_a?(Hash)
      out = {}
      keys.each { |key| out[key] = hash[key] if hash.key?(key) }
      hash.each { |key, value| out[key] = value unless out.key?(key) }
      out
    end

    # ===============================================================================================================
    class Validator
      def initialize(document, data)
        @document = document
        @data = data
        @errors = []
      end

      def call
        unless @data.is_a?(Hash)
          add("document_invalid", "")
          return @errors
        end
        unknown(@data, ENVELOPE_KEYS, "")
        add("schema_unsupported", "schema") unless @data["schema"] == SCHEMA
        add("extensions_invalid", "extensions") if @data.key?("extensions") && !@data["extensions"].is_a?(Hash)
        statement_checks
        rows_checks
        @errors
      end

      private

      def add(code, path) = @errors << Error.new(code: code, path: path)

      def unknown(hash, allowed, path)
        (hash.keys - allowed).each { |key| add("unknown_field", [path, key].reject(&:empty?).join(".")) }
      end

      def object(value, path, allowed)
        return nil if value.nil?
        unless value.is_a?(Hash)
          add("object_invalid", path)
          return nil
        end
        unknown(value, allowed, path)
        value
      end

      def date(value, path)
        return if value.nil?
        ok = value.is_a?(String) && ISO_DATE.match?(value) && (Date.iso8601(value) rescue nil)
        add("date_invalid", path) unless ok
      end

      def text(value, path, max: 500, code: "text_invalid")
        return if value.nil?
        add(code, path) unless value.is_a?(String) && value.length <= max && !value.match?(/[\x00-\x08\x0b\x0c\x0e-\x1f]/)
      end

      def amount(value, path, exponent)
        return if value.nil?
        return add("amount_not_string", path) unless value.is_a?(String)
        return add("amount_invalid", path) unless DECIMAL.match?(value)
        return if exponent.nil?
        digits = value.split(".")[1].to_s.length
        add("amount_scale", path) if digits != exponent || value.match?(/\A-0(?:\.0+)?\z/)
        add("amount_range", path) if BigDecimal(value).abs >= 10**13
      end

      def statement_checks
        statement = @data["statement"]
        return add("statement_missing", "statement") if statement.nil?
        statement = object(statement, "statement", STATEMENT_KEYS)
        return unless statement
        currency = statement["currency"]
        exponent = nil
        if currency.nil?
          add("currency_missing", "statement.currency")
        elsif !currency.is_a?(String) || !Fx::Registry::UNITS.key?(currency)
          add("currency_unknown", "statement.currency")
        else
          exponent = Fx::Registry::UNITS[currency]
        end
        if (institution = object(statement["institution"], "statement.institution", INSTITUTION_KEYS))
          text(institution["name"], "statement.institution.name", max: 100)
        end
        account_checks(statement["account"])
        text(statement["account_type"], "statement.account_type", max: 40) if statement.key?("account_type")
        if (period = object(statement["period"], "statement.period", PERIOD_KEYS))
          date(period["start"], "statement.period.start")
          date(period["end"], "statement.period.end")
          add("period_inverted", "statement.period") if period["start"].is_a?(String) && period["end"].is_a?(String) && period["start"] > period["end"] && ISO_DATE.match?(period["start"]) && ISO_DATE.match?(period["end"])
        end
        %w[opening_balance closing_balance].each do |name|
          balance = object(statement[name], "statement.#{name}", BALANCE_KEYS)
          next unless balance
          add("amount_missing", "statement.#{name}.amount") unless balance.key?("amount") && !balance["amount"].nil?
          amount(balance["amount"], "statement.#{name}.amount", exponent)
          date(balance["on"], "statement.#{name}.on")
          add("sign_frame_invalid", "statement.#{name}.sign_frame") if balance.key?("sign_frame") && !SIGN_FRAMES.include?(balance["sign_frame"])
        end
        add("row_order_invalid", "statement.row_order") if statement.key?("row_order") && !ROW_ORDERS.include?(statement["row_order"])
        if statement.key?("declared_row_count")
          count = statement["declared_row_count"]
          add("declared_row_count_invalid", "statement.declared_row_count") unless count.is_a?(Integer) && count >= 0
        end
        source_checks(statement["source"])
        if (reconciliation = object(statement["reconciliation"], "statement.reconciliation", RECONCILIATION_KEYS))
          add("reconciliation_status_invalid", "statement.reconciliation.status") unless RECONCILIATION_STATUSES.include?(reconciliation["status"])
          amount(reconciliation["difference"], "statement.reconciliation.difference", exponent)
        end
      end

      def account_checks(value)
        account = object(value, "statement.account", ACCOUNT_KEYS)
        return unless account
        if account["key"]
          add("account_key_scheme_invalid", "statement.account.key_scheme") unless KEY_SCHEMES.include?(account["key_scheme"])
          add("account_key_invalid", "statement.account.key") unless account["key"].is_a?(String) && SHA256.match?(account["key"])
        elsif account["key_scheme"]
          add("account_key_scheme_invalid", "statement.account.key_scheme")
        end
        add("last4_invalid", "statement.account.last4") if account["last4"] && !(account["last4"].is_a?(String) && account["last4"].match?(/\A\d{4}\z/))
        add("account_kind_invalid", "statement.account.kind") if account.key?("kind") && !ACCOUNT_KINDS.include?(account["kind"])
        add("account_type_invalid", "statement.account.type") if account["type"] && !(account["type"].is_a?(String) && account["type"].match?(/\A[a-z_]{1,40}\z/))
      end

      def source_checks(value)
        source = object(value, "statement.source", SOURCE_KEYS)
        return unless source
        add("file_sha256_invalid", "statement.source.file_sha256") unless source["file_sha256"].is_a?(String) && SHA256.match?(source["file_sha256"])
        text(source["file_name"], "statement.source.file_name", max: 255)
        add("source_format_invalid", "statement.source.format") if source["format"] && !SOURCE_FORMATS.include?(source["format"])
        add("channel_invalid", "statement.source.channel") if source["channel"] && !CHANNELS.include?(source["channel"])
        if (parser = object(source["parser"], "statement.source.parser", PARSER_KEYS))
          text(parser["id"], "statement.source.parser.id", max: 100)
          text(parser["version"], "statement.source.parser.version", max: 50)
          add("parser_incomplete", "statement.source.parser") unless parser["id"].is_a?(String) && parser["version"].is_a?(String)
        end
      end

      def rows_checks
        rows = @data["rows"]
        return add("rows_missing", "rows") if rows.nil?
        return add("rows_invalid", "rows") unless rows.is_a?(Array)
        exponent = @document.exponent
        statement_currency = @document.currency
        rows.each_with_index do |row, index|
          path = "rows.#{index}"
          next add("row_invalid", path) unless row.is_a?(Hash)
          unknown(row, ROW_KEYS, path)
          add("extensions_invalid", "#{path}.extensions") if row.key?("extensions") && !row["extensions"].is_a?(Hash)
          evidence = object(row["evidence"], "#{path}.evidence", EVIDENCE_KEYS)
          if evidence
            object(evidence["source_ref"], "#{path}.evidence.source_ref", SOURCE_REF_KEYS)
            add("raw_invalid", "#{path}.evidence.raw") if evidence.key?("raw") && !(evidence["raw"].is_a?(Hash) && evidence["raw"].values.all?(String))
            text(evidence["text"], "#{path}.evidence.text", max: 4000)
          end
          extracted = object(row["extracted"], "#{path}.extracted", EXTRACTED_KEYS)
          layer_values(extracted, "#{path}.extracted", exponent, statement_currency) if extracted
          if extracted
            confidence = extracted["confidence"]
            if extracted.key?("confidence")
              ok = confidence.is_a?(Hash) && confidence.values.all? { |item| item.is_a?(Numeric) && item.between?(0, 1) }
              add("confidence_invalid", "#{path}.extracted.confidence") unless ok
            end
            add("issues_invalid", "#{path}.extracted.issues") if extracted.key?("issues") && !(extracted["issues"].is_a?(Array) && extracted["issues"].all?(String))
          end
          normalized = object(row["normalized"], "#{path}.normalized", NORMALIZED_KEYS)
          add("normalized_missing", "#{path}.normalized") if normalized.nil?
          if normalized
            layer_values(normalized, "#{path}.normalized", exponent, statement_currency)
            add("direction_invalid", "#{path}.normalized.direction") if normalized["direction"] && !DIRECTIONS.include?(normalized["direction"])
            amount_value = @document.class.decimal(normalized["amount"])
            if amount_value && DIRECTIONS.include?(normalized["direction"])
              expected = amount_value.negative? ? "debit" : amount_value.positive? ? "credit" : "zero"
              add("direction_conflict", "#{path}.normalized.direction") if expected != normalized["direction"]
            end
          end
          interpretation_checks(row["interpretation"], "#{path}.interpretation")
          corrections_checks(row["corrections"], "#{path}.corrections", exponent)
        end
      end

      def layer_values(layer, path, exponent, statement_currency)
        date(layer["transaction_date"], "#{path}.transaction_date")
        date(layer["posting_date"], "#{path}.posting_date")
        text(layer["description"], "#{path}.description")
        text(layer["merchant"], "#{path}.merchant", max: 200)
        text(layer["bank_reference"], "#{path}.bank_reference", max: 100)
        amount(layer["amount"], "#{path}.amount", exponent)
        amount(layer["balance"], "#{path}.balance", exponent)
        add("currency_unknown", "#{path}.currency") if layer["currency"] && !Fx::Registry::UNITS.key?(layer["currency"])
        add("row_currency_mismatch", "#{path}.currency") if layer["currency"] && layer["currency"] != statement_currency
        add("pending_invalid", "#{path}.pending") if layer.key?("pending") && ![true, false].include?(layer["pending"])
      end

      def interpretation_checks(value, path)
        layer = object(value, path, INTERPRETATION_KEYS)
        return unless layer
        text(layer["category"], "#{path}.category", max: 200)
        add("kind_invalid", "#{path}.kind") if layer["kind"] && !Finance::Domain::TRANSACTION_KINDS.include?(layer["kind"])
        add("kind_hints_invalid", "#{path}.kind_hints") if layer.key?("kind_hints") && !(layer["kind_hints"].is_a?(Array) && layer["kind_hints"].all?(String))
        add("category_source_invalid", "#{path}.category_source") if layer["category_source"] && !Finance::Domain::CATEGORY_SOURCES.include?(layer["category_source"])
        add("confidence_invalid", "#{path}.confidence") if layer.key?("confidence") && !(layer["confidence"].is_a?(Numeric) && layer["confidence"].between?(0, 1))
        if (model = object(layer["model"], "#{path}.model", MODEL_KEYS))
          add("model_incomplete", "#{path}.model") unless model["id"].is_a?(String) && (model["version"].nil? || model["version"].is_a?(String))
        end
      end

      def corrections_checks(value, path, exponent)
        corrections = object(value, path, CORRECTABLE)
        return unless corrections
        corrections.each do |field, item|
          next unless CORRECTABLE.include?(field)
          item_path = "#{path}.#{field}"
          next add("object_invalid", item_path) unless item.is_a?(Hash)
          unknown(item, CORRECTION_KEYS, item_path)
          add("correction_value_missing", item_path) unless item.key?("value")
          add("correction_by_invalid", "#{item_path}.by") unless item["by"] == "user"
          add("correction_at_invalid", "#{item_path}.at") if item["at"] && !(item["at"].is_a?(String) && (Time.iso8601(item["at"]) rescue nil))
          case field
          when "transaction_date", "posting_date" then date(item["value"], "#{item_path}.value")
          when "amount" then amount(item["value"], "#{item_path}.value", exponent)
          when "kind" then add("kind_invalid", "#{item_path}.value") unless Finance::Domain::TRANSACTION_KINDS.include?(item["value"])
          else text(item["value"], "#{item_path}.value")
          end
        end
      end
    end

    # ===============================================================================================================
    class Checks
      def initialize(document)
        @document = document
        @findings = []
      end

      def call
        balance_equation
        running_balance
        row_count
        duplicates
        period
        @findings
      end

      private

      def add(code, severity, row: nil, expected: nil, actual: nil, detail: {})
        @findings << Finding.new(code: code, severity: severity, row: row, expected: expected, actual: actual, detail: detail.freeze)
      end

      def exponent = @document.exponent

      def fmt(value) = value && exponent ? @document.class.format_amount(value, exponent) || value.to_s("F") : value&.to_s("F")

      def amount_of(row) = @document.class.decimal(row.effective("amount"))

      def balance_of(row) = @document.class.decimal(row.effective("balance"))

      # Rows in chronological order of the document (newest_first documents are walked from the end).
      def chronological
        list = @document.rows
        @document.statement["row_order"] == "newest_first" ? list.reverse : list
      end

      def balance_equation
        opening = @document.balance_in_account_sign("opening_balance")
        closing = @document.balance_in_account_sign("closing_balance")
        amounts = @document.rows.map { |row| amount_of(row) }
        reasons = []
        reasons << "opening_missing" if opening.nil?
        reasons << "closing_missing" if closing.nil?
        reasons << "amount_missing" if amounts.any?(&:nil?)
        reasons << "currency_unknown" if exponent.nil?
        if reasons.any?
          @document.rows.each { |row| add("amount_missing", :review, row: row.index) if amount_of(row).nil? }
          return add("balance_equation_not_checkable", :info, detail: {"reasons" => reasons})
        end
        expected = opening + amounts.sum(BigDecimal(0))
        return if expected == closing
        add("balance_equation_mismatch", :error, expected: fmt(expected), actual: fmt(closing), detail: {"difference" => fmt(closing - expected)})
      end

      # previous balance + amount = this row's balance, starting from the opening balance when printed. A row without a
      # printed balance carries the computed one forward; an unreadable amount ends the chain.
      def running_balance
        previous = @document.balance_in_account_sign("opening_balance")
        chronological.each do |row|
          amount = amount_of(row)
          printed = balance_of(row)
          if amount.nil?
            previous = printed
            next
          end
          if previous && printed && previous + amount != printed
            add("running_balance_break", :error, row: row.index, expected: fmt(previous + amount), actual: fmt(printed))
          end
          previous = printed || (previous && previous + amount)
        end
      end

      def row_count
        declared = @document.statement["declared_row_count"]
        return unless declared.is_a?(Integer)
        add("row_count_mismatch", :error, expected: declared, actual: @document.rows.length) if declared != @document.rows.length
      end

      def duplicates
        seen = Hash.new(0)
        references = {}
        @document.rows.each do |row|
          key = @document.duplicate_key(row)
          if key
            seen[key] += 1
            add("duplicate_key", :info, row: row.index, expected: 1, actual: seen[key], detail: {"key" => key}) if seen[key] > 1
          end
          stored = row.normalized["duplicate_key"]
          add("duplicate_key_mismatch", :review, row: row.index, expected: key, actual: stored) if stored && key && stored != key
          reference = row.extracted["bank_reference"]
          next if reference.nil? || reference.to_s.empty?
          add("repeated_bank_reference", :review, row: row.index, expected: "unique", actual: reference, detail: {"first_row" => references[reference]}) if references.key?(reference)
          references[reference] ||= row.index
        end
      end

      def period
        period = @document.statement["period"]
        return unless period.is_a?(Hash) && period["start"].is_a?(String) && period["end"].is_a?(String)
        @document.rows.each do |row|
          date = row.effective("transaction_date")
          next unless date.is_a?(String) && ISO_DATE.match?(date)
          add("date_outside_period", :review, row: row.index, expected: "#{period["start"]}..#{period["end"]}", actual: date) if date < period["start"] || date > period["end"]
        end
      end
    end

    # ===============================================================================================================
    module Continuity
      # Documents of the same account key and currency, ordered by period start. Findings use `detail` {"between" => [i, j]}
      # (indices in the order given).
      def self.call(documents)
        findings = []
        usable = documents.each_with_index.select { |doc, _| doc.fetch_path("statement", "period", "start").is_a?(String) && doc.fetch_path("statement", "period", "end").is_a?(String) && doc.fetch_path("statement", "account", "key") }
        usable.group_by { |doc, _| [doc.fetch_path("statement", "account", "key"), doc.currency] }.each_value do |group|
          group.sort_by { |doc, _| doc.fetch_path("statement", "period", "start") }.each_cons(2) do |(left, i), (right, j)|
            between = {"between" => [i, j]}
            finish = (Date.iso8601(left.fetch_path("statement", "period", "end")) rescue next)
            start = (Date.iso8601(right.fetch_path("statement", "period", "start")) rescue next)
            if start > finish + 1
              findings << Finding.new(code: "period_gap", severity: :review, row: nil, expected: (finish + 1).iso8601, actual: start.iso8601, detail: between.freeze)
            elsif start <= finish
              findings << Finding.new(code: "period_overlap", severity: :review, row: nil, expected: (finish + 1).iso8601, actual: start.iso8601, detail: between.freeze)
            end
            closing = left.balance_in_account_sign("closing_balance")
            opening = right.balance_in_account_sign("opening_balance")
            if closing && opening && closing != opening
              exp = left.exponent
              fmt = ->(value) { exp ? StatementDocument.format_amount(value, exp) || value.to_s("F") : value.to_s("F") }
              findings << Finding.new(code: "balance_discontinuity", severity: :error, row: nil, expected: fmt.(closing), actual: fmt.(opening), detail: between.freeze)
            end
          end
        end
        findings.freeze
      end
    end

    # ===============================================================================================================
    module StatementAdapter
      CHANNELS = {"upload" => "device_upload", "import" => "website_upload"}.freeze
      FORMATS = {".csv" => "csv", ".tsv" => "tsv", ".xlsx" => "xlsx", ".ofx" => "ofx", ".qfx" => "ofx"}.freeze

      def self.call(statement)
        currency = statement.currency
        exponent = Fx::Registry::UNITS[currency]
        account = statement.bank_account
        transactions = statement.transactions.reorder(:booked_on, :id).to_a
        doc_statement = {"currency" => currency}
        doc_statement["institution"] = {"name" => account.bank_name} if account&.bank_name.present?
        if account
          info = {}
          if account.identity_key.present?
            info["key"] = account.identity_key
            info["key_scheme"] = "sha256-v1"
          end
          info["last4"] = account.last4 if account.last4.present?
          info["kind"] = account.kind if StatementDocument::ACCOUNT_KINDS.include?(account.kind)
          info["type"] = account.account_type if account.account_type.present?
          doc_statement["account"] = info unless info.empty?
        end
        if statement.closing_balance
          closing = {"amount" => money(statement.closing_balance, exponent)}
          closing["on"] = statement.closing_balance_on.iso8601 if statement.closing_balance_on
          liability = account && (account.kind == "credit" || Finance::Domain.liability?(account.account_type))
          closing["sign_frame"] = "owed_positive" if liability
          doc_statement["closing_balance"] = closing
        end
        source = {"file_sha256" => statement.sha256, "file_name" => statement.filename}
        format = FORMATS[File.extname(statement.filename.to_s).downcase]
        source["format"] = format if format
        channels = transactions.map { |row| CHANNELS[row.entry_origin] }.uniq
        source["channel"] = channels.first if channels.length == 1 && channels.first
        doc_statement["source"] = source
        {
          "schema" => SCHEMA,
          "statement" => doc_statement,
          "rows" => transactions.map { |row| row_hash(row, exponent) },
          "extensions" => {"rails" => {"statement_id" => statement.id, "transaction_count" => statement.transaction_count,
                                       "balance_observed_on" => statement.balance_observed_on&.iso8601}.compact}
        }.then { |hash| StatementDocument.from_h(hash) }
      end

      def self.money(value, exponent)
        decimal = BigDecimal(value.to_s)
        (exponent && StatementDocument.format_amount(decimal, exponent)) || decimal.to_s("F")
      end

      def self.row_hash(row, exponent)
        locked = Array(row.user_locked_fields)
        normalized = {"transaction_date" => row.booked_on.iso8601, "amount" => money(row.amount, exponent), "pending" => row.bank_posting_status == "pending"}
        normalized["description"] = row.description unless locked.include?("description")
        interpretation = {}
        interpretation["category"] = row.category unless locked.include?("category") || row.category.nil?
        interpretation["kind"] = row.kind unless locked.include?("kind")
        interpretation["category_source"] = row.category_source if row.category_source.present?
        interpretation["confidence"] = row.category_confidence / 100.0 if row.category_confidence
        interpretation["model"] = {"id" => row.category_model} if row.category_model.present?
        corrections = {}
        corrections["description"] = {"value" => row.description, "by" => "user"} if locked.include?("description")
        corrections["category"] = {"value" => row.category, "by" => "user"} if locked.include?("category") && row.category
        corrections["kind"] = {"value" => row.kind, "by" => "user"} if locked.include?("kind")
        rails = {"transaction_id" => row.id, "uuid" => row.uuid, "entry_origin" => row.entry_origin, "posting_status" => row.bank_posting_status,
                 "locked_fields" => locked.presence, "deleted_at" => row.deleted_at&.iso8601}.compact
        {
          "evidence" => {},
          "extracted" => {"description" => row.original_description},
          "normalized" => normalized,
          "interpretation" => interpretation,
          "corrections" => corrections,
          "extensions" => {"rails" => rails}
        }
      end
    end
  end
end
