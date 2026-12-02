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
          cards = attrs.delete(:cards)
          account = @user.finance_bank_accounts.new(attrs.merge(manual: true, sort_order: sort += 1))
          raise Duplicate if duplicate?(account)
          account.save!
          create_instruments(account, cards)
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
        if self.class.instruments?
          raise Invalid if PaymentInstrument.where(bank_account_id: ids).joins(:transactions).exists?
          PaymentInstrument.where(user_id: @user.id, bank_account_id: ids).delete_all
        end
        records.each do |account|
          AuditEvent.record!(user: @user, action: "delete", subject: account, batch_id: key, changes: {undo: ACTION})
          account.destroy!
        end
        execution.update!(undone_at: Time.current)
      end
    end

    # Validated facility details of one row: a note built HERE from the typed values (never the client's text),
    # and the cards to attach. Empty for rows without facility fields.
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
        raise Invalid unless card["settles_into"].blank? || Fx::Registry::UNITS.key?(card["settles_into"])
        raise Invalid unless card["settlement_mode"].blank? || %w[partial full].include?(card["settlement_mode"])
        raise Invalid unless card["last4"].blank? || card["last4"].match?(/\A\d{4}\z/)
        card.slice(*CARD_FIELDS).transform_values(&:strip).compact_blank
      end
      owed_known = row["amount"].to_s.strip.present?
      note = self.class.facility_note(currency: row["currency"].to_s, available: available, limit: limit, shared: row["shared_credit"] == "true" || cards.size > 1,
        installments: row["installments"] == "true", cards: cards, owed_known: owed_known, on: row["date"].presence || @user.finance_today.iso8601, zh: I18n.locale.to_s.start_with?("zh"))
      {note: note.presence, cards: cards}
    end

    # The same text as packages/billie-commands facilityNote (desktop), so both platforms read alike.
    def self.facility_note(currency:, available:, limit:, shared:, installments:, cards:, owed_known:, on:, zh: false)
      money = ->(value) { value.to_s("F").then { |s| s.include?(".") ? s.sub(/\.(\d)\z/, '.\10') : "#{s}.00" } }
      parts = []
      if shared
        list = cards.map do |card|
          if card["settles_into"].present?
            partial = card["settlement_mode"] == "partial"
            zh ? "#{card["currency"]}（#{partial ? "部分" : ""}结算为#{card["settles_into"]}）" : "#{card["currency"]} (#{partial ? "partly " : ""}settled in #{card["settles_into"]})"
          else
            card["currency"]
          end
        end
        parts << (zh ? "共享信用额度；卡：#{list.join("、")}" : "Shared credit line; cards: #{list.join(", ")}")
      end
      parts << (zh ? "可用额度 #{money.(available)} #{currency}（#{on}）" : "Available credit #{money.(available)} #{currency} on #{on}") if available
      if available && limit
        used = money.(limit - available)
        parts << (zh ? "已用额度 #{used} #{currency}（不等于欠款）" : "Utilized credit #{used} #{currency} (not the amount owed)")
      end
      parts << (zh ? "有分期付款（明细未知）" : "Instalment plans: yes (details unknown)") if installments
      parts << (zh ? "实际欠款：未知" : "Amount owed: unknown") unless owed_known
      parts.join(zh ? "。" : ". ").first(500)
    end

    # Payment instruments exist once the multi-currency ledger (finance_payment_instruments) is migrated; until
    # then the cards are recorded in the line's note only.
    def self.instruments?
      Finance.const_defined?(:PaymentInstrument) && Finance::PaymentInstrument.table_exists?
    rescue NameError, ActiveRecord::ActiveRecordError
      false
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

    def create_instruments(account, cards)
      return if cards.blank? || !self.class.instruments?
      cards.each do |card|
        PaymentInstrument.create!(user: @user, bank_account: account, instrument_type: "physical_card", label: card["label"], last4: card["last4"])
      end
    end

    def fingerprint(account)
      Digest::SHA256.hexdigest(account.attributes.sort.to_json)
    end
  end
end
