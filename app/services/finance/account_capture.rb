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
      attributes = rows.map { |row| attributes_for(row.except("origins"), snapshot: source != "manual") }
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
          account = @user.finance_bank_accounts.new(attrs.merge(manual: true, sort_order: sort += 1))
          raise Duplicate if duplicate?(account)
          account.save!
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
        records.each do |account|
          AuditEvent.record!(user: @user, action: "delete", subject: account, batch_id: key, changes: {undo: ACTION})
          account.destroy!
        end
        execution.update!(undone_at: Time.current)
      end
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

    def fingerprint(account)
      Digest::SHA256.hexdigest(account.attributes.sort.to_json)
    end
  end
end
