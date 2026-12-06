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
      attributes = rows.map do |row|
        details = row["classification"]
        raise Invalid if row.key?("classification") && (source != "manual" || !details.is_a?(Hash))
        attrs = attributes_for(row.except("origins", "classification", *FACILITY), snapshot: source != "manual").merge(facility_for(row))
        attrs[:classification] = details.sort.to_h if details.present?
        attrs
      end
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
          details = attrs.delete(:classification)
          account = @user.finance_bank_accounts.new(attrs.merge(manual: true, sort_order: sort += 1))
          raise Duplicate if duplicate?(account)
          apply_classification(account, details) if details
          AccountCategoryAssignment.apply!(account) if source == "manual"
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
      available = capture_money(available, row["currency"])
      raise Invalid unless [nil, "true"].include?(row["shared_credit"]) && [nil, "true"].include?(row["installments"])
      limit = row["credit_limit"].to_s.strip.delete(",").presence&.to_d
      raise Invalid if available && limit && available > limit
      cards = row["cards"]
      raise Invalid if !cards.nil? && !(cards.is_a?(Array) && cards.size.between?(1, MAX_CARDS))
      cards = Array(cards).map do |card|
        raise Invalid unless card.is_a?(Hash) && (card.keys - CARD_FIELDS).empty? && card.values.all? { |v| v.is_a?(String) }
        raise Invalid unless Fx::Registry::UNITS.key?(card["currency"].to_s) && card["label"].to_s.strip.length.between?(1, 60)
        raise Invalid if card["settles_into"].present? && !(Fx::Registry::UNITS.key?(card["settles_into"]) && card["settles_into"] != card["currency"])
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
      raise Invalid if bank.size > 100 || !(suffix.empty? || suffix.match?(/\A\d{4}\z/))
      raise Invalid unless date.empty? || date.match?(/\A\d{4}-\d{2}-\d{2}\z/)
      signed = capture_money(amount, currency, signed: true)
      raise Invalid if amount.present? && date.blank?
      day = Date.iso8601(date) if date.present?
      today = @user.finance_today
      raise Invalid if day && day > today
      base = BankAccount::SUBTYPES[type] || type
      signed = -signed if signed && Domain.liability?(base)
      limit = row["credit_limit"].to_s.strip.delete(",")
      limit = capture_money(limit, currency)
      raise Invalid if limit && !Domain.liability?(base)
      raise Invalid unless [nil, "true", "false"].include?(row["include"])
      {credit_limit: limit, include_in_net_worth: row["include"] != "false", name: name, custom_name: name, account_type: type, currency: currency, bank_name: bank.presence, last4: suffix.presence,
       balance_snapshot: snapshot && signed.present? && date.present?, opening_balance: signed || 0, balance_pending: signed.nil?, opening_balance_on: day,
       identity_key: BankAccount.statement_key(bank, suffix, base)}
    rescue Date::Error
      raise Invalid
    end

    private

    def capture_money(text, currency, signed: false)
      return if text.empty?
      raise Invalid unless text.match?(/\A[+-]?\d{1,12}(?:\.\d{1,30})?\z/)
      value = BigDecimal(text)
      places = [Fx::Registry::UNITS.fetch(currency) { raise Invalid }, 2].min
      raise Invalid if (!signed && value.negative?) || value != value.round(places)
      value
    end

    def apply_classification(account, details)
      keys = %w[global_institution_id institution_name account_category_id new_category_name tag_ids new_tag_name crypto_kind holdings]
      raise Invalid if (details.keys - keys).any?
      %w[global_institution_id institution_name new_category_name new_tag_name crypto_kind].each do |key|
        raise Invalid if details.key?(key) && !details[key].is_a?(String)
      end
      if details.key?("account_category_id")
        raise Invalid unless details["account_category_id"].is_a?(Integer) && details["account_category_id"].positive?
      end
      raise Invalid if details["global_institution_id"].present? && details["institution_name"].present?
      account.global_institution_id = details["global_institution_id"]
      account.user_institution = InstitutionSearch.resolve_custom!(user: @user, name: details["institution_name"]) if details["institution_name"].present?
      category = if details["new_category_name"].present?
        AccountCategory.find_or_create_for(user: @user, name: details["new_category_name"])
      elsif details["account_category_id"]
        @user.finance_account_categories.find(details["account_category_id"])
      end
      if category
        account.account_category = category
        account.category_auto_assigned = false
      end

      ids = details.fetch("tag_ids", [])
      raise Invalid unless ids.is_a?(Array) && ids.all? { |id| id.is_a?(Integer) && id.positive? }
      tags = @user.finance_tags.find(ids.uniq)
      tags << Tag.find_or_create_for(user: @user, name: details["new_tag_name"]) if details["new_tag_name"].present?
      account.tags = tags.uniq
      account.crypto_kind = details["crypto_kind"]
      holdings = details.fetch("holdings", [])
      raise Invalid unless holdings.is_a?(Array)
      raise Invalid unless holdings.empty? || account.crypto?
      holdings.each do |holding|
        raise Invalid unless holding.is_a?(Hash) && (holding.keys - %w[asset quantity cost_basis]).empty?
        raise Invalid unless holding["quantity"].to_s.match?(/\A(?:\d{1,20}(?:\.\d{1,10})?|\.\d{1,10})\z/)
        cost = holding["cost_basis"]
        raise Invalid if cost.present? && !cost.to_s.match?(/\A(?:\d{1,18}(?:\.\d{1,2})?|\.\d{1,2})\z/)
        account.crypto_holdings.build(user: @user, crypto_asset_id: holding["asset"], quantity: holding["quantity"], cost_basis: cost)
      end
    rescue ActiveRecord::RecordNotFound
      raise Invalid
    end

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
      facts = account.attributes.sort
      tags = account.tag_ids.sort
      holdings = account.crypto_holdings.order(:id).pluck(:crypto_asset_id, :quantity, :cost_basis)
      facts << ["tags", tags] if tags.any?
      facts << ["holdings", holdings] if holdings.any?
      Digest::SHA256.hexdigest(facts.to_json)
    end
  end
end
