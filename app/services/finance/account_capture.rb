module Finance
  # A reviewed proposal never contains raw OCR or the person's original text.
  # Rows keep their own currency (any ISO 4217 code the FX registry knows). Currency and country/region
  # are independent: nothing here asks for or infers a country.
  class AccountCapture
    class Invalid < StandardError; end
    class Duplicate < Invalid; end
    ACTION = "accounts.create_batch"
    UUID = /\A[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\z/i
    FIELDS = %w[name type currency institution last4 amount date].freeze
    # "text": the Accounts assistant's local parser; "screenshot": OCR; "ai": a proposal from Billie AI the person reviewed.
    # "manual": Quick Add on Accounts & Assets (typed by the person, no AI).
    SOURCES = %w[text screenshot ai manual].freeze
    # Optional Quick Add details ("More details"): a credit limit for a liability and "count in net worth".
    OPTIONAL = %w[credit_limit include].freeze
    # A credit line described in natural language (account.create_batch, docs/architecture/nl-intelligence-engine.md):
    # available credit, a line shared by several cards, instalment plans, and the cards themselves. The cards are
    # details of the ONE liability, never accounts of their own. The amount owed stays unknown unless stated.
    FACILITY = %w[available_credit shared_credit installments cards].freeze
    CARD_FIELDS = %w[currency label settles_into settlement_mode last4].freeze
    MAX_CARDS = 6

    def initialize(user, currency)
      @user, @currency = user, currency
    end

    def call(key:, rows:, source:, confirmed:)
      raise Invalid unless confirmed == true && key.is_a?(String) && key.match?(UUID)
      raise Invalid unless SOURCES.include?(source) && rows.is_a?(Array) && rows.size.between?(1, 20)
      origins = rows.map do |row|
        raise Invalid unless row.is_a?(Hash)
        evidence = row.fetch("origins", {})
        raise Invalid unless evidence.is_a?(Hash) && (evidence.keys - FIELDS).empty? && (evidence.values - [source, "suggested", "edited", "unknown"]).empty?
        evidence
      end
      # A balance read from a statement or screenshot is a dated snapshot: entries up to that day are already in it.
      # A balance typed into Quick Add is an opening balance, like the manual account form: later entries move it.
      attributes = rows.map { |row| attributes_for(row.except("origins", *FACILITY), snapshot: source != "manual").merge(facility_for(row)) }
      digest = Digest::SHA256.hexdigest([ACTION, source, attributes, origins].to_json)
      @user.with_lock do
        execution = @user.finance_command_executions.find_by(idempotency_key: key)
        if execution
          raise Invalid unless execution.action_id == ACTION && execution.request_digest == digest && execution.undone_at.nil?
          ids = execution.result.fetch("ids")
          raise Invalid unless @user.finance_bank_accounts.where(id: ids).count == ids.size
          next ids
        end
        sort = @user.finance_bank_accounts.maximum(:sort_order).to_i
        ids = attributes.each_with_index.map do |attrs, index|
          facility = attrs.delete(:facility)
          account = @user.finance_bank_accounts.new(attrs.merge(manual: true, sort_order: sort += 1))
          raise Duplicate if duplicate?(account)
          account.save!
          create_facility(account, facility, source) if facility
          AuditEvent.record!(user: @user, actor: "user", action: "create", subject: account, summary: account.display_name,
            batch_id: key, changes: {source: source, origins: origins[index], confirmed: true, balance_pending: account.balance_pending, fields: attrs.except(:identity_key)})
          account.id
        end
        accounts = @user.finance_bank_accounts.where(id: ids)
        @user.finance_command_executions.create!(idempotency_key: key, action_id: ACTION, request_digest: digest, result: {ids: ids},
          undo_payload: accounts.to_h { |a| [a.id.to_s, fingerprint(a)] }, undo_expires_at: 1.day.from_now)
        ids
      end
    end

    def undo(key)
      @user.with_lock do
        execution = @user.finance_command_executions.find_by!(action_id: ACTION, idempotency_key: key)
        return if execution.undone_at?
        raise Invalid unless execution.undo_expires_at&.future?
        ids = execution.result.fetch("ids")
        records = @user.finance_bank_accounts.where(id: ids).order(:id).lock.to_a
        raise Invalid unless records.size == ids.size && records.all? { |a| execution.undo_payload[a.id.to_s] == fingerprint(a) }
        raise Invalid if @user.finance_transactions.where(bank_account_id: ids).exists? || @user.finance_statements.where(bank_account_id: ids).exists? ||
          @user.finance_statement_drafts.where(bank_account_id: ids).exists? || @user.finance_receipts.where(bank_account_id: ids).exists? ||
          @user.finance_recurring_rules.where("template->>'account_id' IN (:ids) OR template->>'to_account_id' IN (:ids)", ids: ids.map(&:to_s)).exists?
        raise Invalid if PaymentInstrument.where(user_id: @user.id, bank_account_id: ids).joins(:transactions).exists?
        records.each do |account|
          AuditEvent.record!(user: @user, action: "delete", subject: account, batch_id: key, changes: {undo: ACTION})
          account.destroy!
        end
        execution.update!(undone_at: Time.current)
      end
    end

    # Validated facility details of one row (a credit line described in natural language): the structured facts the
    # line keeps (finance_credit_facility_profiles) and the cards on it (finance_payment_instruments, each with its
    # currency subledger and settlement). Empty for rows without facility fields. Nothing unknown becomes 0.
    def facility_for(row)
      return {} unless row.is_a?(Hash) && (row.keys & FACILITY).any?
      type = row["type"].to_s
      raise Invalid unless type == "credit_card"
      available = row["available_credit"].to_s.strip.delete(",")
      raise Invalid unless available.empty? || available.match?(/\A\d{1,12}(?:\.\d{1,2})?\z/)
      raise Invalid unless [nil, "true"].include?(row["shared_credit"]) && [nil, "true"].include?(row["installments"])
      limit = row["credit_limit"].to_s.strip.delete(",").presence&.to_d
      available = available.presence&.to_d
      raise Invalid if available && limit && available > limit
      cards = row["cards"]
      raise Invalid unless cards.nil? || (cards.is_a?(Array) && cards.size.between?(1, MAX_CARDS))
      cards = Array(cards).map do |card|
        raise Invalid unless card.is_a?(Hash) && (card.keys - CARD_FIELDS).empty? && card.values.all? { |v| v.is_a?(String) }
        raise Invalid unless Fx::Registry::UNITS.key?(card["currency"].to_s) && card["label"].to_s.strip.length.between?(1, 60)
        raise Invalid unless card["settles_into"].blank? || (Fx::Registry::UNITS.key?(card["settles_into"]) && card["settles_into"] != card["currency"])
        raise Invalid unless card["settlement_mode"].blank? || %w[partial full].include?(card["settlement_mode"])
        raise Invalid unless card["last4"].blank? || card["last4"].match?(/\A\d{4}\z/)
        card.slice(*CARD_FIELDS).transform_values(&:strip).compact_blank
      end
      observed_on = row["date"].presence || @user.finance_today.iso8601
      {facility: {"shared" => row["shared_credit"] == "true" || cards.size > 1, "available_credit" => available&.to_s("F"),
                  "available_credit_on" => available ? observed_on : nil, "outstanding_known" => row["amount"].to_s.strip.present?,
                  "installments" => (row["installments"] == "true") ? "present" : "unknown", "cards" => cards}}
    end

    # The same name, or the same institution + last four digits + base type, as an existing account.
    def duplicate?(account)
      @user.finance_bank_accounts.where("LOWER(COALESCE(NULLIF(custom_name,''), name)) = LOWER(?)", account.name).exists? ||
        (account.identity_key.present? && @user.finance_bank_accounts.exists?(identity_key: account.identity_key))
    end

    # Validated, ledger-signed attributes for one reviewed row (also used by SmartCommand accounts.create).
    def attributes_for(row, snapshot: true)
      raise Invalid unless row.is_a?(Hash) && (row.keys - FIELDS - OPTIONAL).empty? && row.values.all? { |v| v.is_a?(String) }
      name, type, currency, bank, suffix, amount, date = FIELDS.map { |key| row[key].to_s.strip }
      raise Invalid unless name.length.between?(1, 60) && BankAccount::DISPLAY_TYPES.include?(type) && Fx::Registry::UNITS.key?(currency)
      raise Invalid if bank.size > 60 || !(suffix.empty? || suffix.match?(/\A\d{4}\z/))
      raise Invalid unless date.empty? || date.match?(/\A\d{4}-\d{2}-\d{2}\z/)
      raise Invalid unless amount.empty? || amount.match?(/\A-?\d{1,12}(?:\.\d{1,2})?\z/)
      raise Invalid if amount.present? && date.blank?
      day = Date.iso8601(date) if date.present?
      today = @user.finance_today
      raise Invalid if day && day > today
      signed = amount.presence&.to_d
      base = BankAccount::SUBTYPES[type] || type
      signed = -signed if signed && Domain.liability?(base)
      limit = row["credit_limit"].to_s.strip.delete(",")
      raise Invalid unless limit.empty? || (limit.match?(/\A\d{1,12}(?:\.\d{1,2})?\z/) && Domain.liability?(base))
      raise Invalid unless [nil, "true", "false"].include?(row["include"])
      {credit_limit: limit.presence&.to_d, include_in_net_worth: row["include"] != "false", name: name, custom_name: name, account_type: type, currency: currency, bank_name: bank.presence, last4: suffix.presence,
       balance_snapshot: snapshot && signed.present? && date.present?, opening_balance: signed || 0, balance_pending: signed.nil?, opening_balance_on: day,
       identity_key: BankAccount.statement_key(bank, suffix, base)}
    rescue Date::Error
      raise Invalid
    end

    private

    # The line's profile, its currency subledgers (the primary currency, and each card currency the person stated) and
    # one payment instrument per card linked to the profile. All inside the batch's transaction.
    def create_facility(account, facility, source)
      AccountCurrencyLedger.ensure!(account, account.currency, origin: "primary")
      profile = CreditFacilityProfile.create!(user: @user, bank_account: account, shared: facility["shared"], source: source,
        available_credit: facility["available_credit"]&.to_d, available_credit_on: facility["available_credit_on"],
        outstanding_status: facility["outstanding_known"] ? "known" : "unknown", installment_status: facility["installments"])
      facility["cards"].each do |card|
        AccountCurrencyLedger.ensure!(account, card["currency"], origin: (card["currency"] == account.currency) ? "primary" : "user")
        instrument = PaymentInstrument.create!(user: @user, bank_account: account, instrument_type: "physical_card", label: card["label"], last4: card["last4"])
        CreditFacilityInstrument.create!(user: @user, profile: profile, payment_instrument: instrument, currency_code: card["currency"],
          settles_into_currency: card["settles_into"], settlement_mode: card["settles_into"].present? ? (card["settlement_mode"] || "full") : nil)
      end
    end

    def fingerprint(account)
      Digest::SHA256.hexdigest(account.attributes.sort.to_json)
    end
  end
end
