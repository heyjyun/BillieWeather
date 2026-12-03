require "bigdecimal"

module Finance
  # Current-page awareness for the global Ask Billie assistant (docs/architecture/ask-billie-global.md).
  #
  # The browser sends only a page identifier (the Rails controller name it was rendered for) and an
  # optional record id. Nothing else from the client is trusted: the page must be on the allow-list,
  # and a record is reloaded here through the signed-in person's own associations. A record that does
  # not exist or belongs to someone else resolves to "no record", indistinguishable from a missing one.
  #
  # The resolved context is a minimized projection: no account numbers, notes, document contents,
  # file names or email. Strings that look like account numbers or credentials are dropped.
  class AskBilliePageContext
    # page => [suggestion keys]. The first entries are the ones the panel shows first.
    PAGES = {
      "dashboard" => %w[getting_started run_out_of_cash will_customer_pay tax_deductible],
      "transactions" => %w[explain_transaction tax_deductible spending_summary improve_cash_flow],
      "entries" => %w[explain_transaction tax_deductible spending_summary],
      "manual" => %w[spending_summary tax_deductible improve_cash_flow],
      "forecast" => %w[run_out_of_cash riskiest_invoices bad_debt_exposure improve_cash_flow],
      "forecast_scenarios" => %w[run_out_of_cash bad_debt_exposure improve_cash_flow],
      "receivables" => %w[riskiest_invoices bad_debt_exposure collect_90_days will_customer_pay],
      "receivable_invoices" => %w[will_customer_pay collect_90_days riskiest_invoices bad_debt_exposure],
      "insights" => %w[improve_cash_flow run_out_of_cash spending_summary tax_deductible],
      "tax_preparation" => %w[tax_deductible spending_summary],
      "budgets" => %w[spending_summary improve_cash_flow],
      "recurring_rules" => %w[run_out_of_cash improve_cash_flow],
      "accounts" => %w[run_out_of_cash improve_cash_flow],
      "receipts" => %w[tax_deductible spending_summary],
      "reconciliation" => %w[spending_summary],
      "statements" => %w[import_statement getting_started spending_summary],
      "categories" => %w[spending_summary tax_deductible],
      "reports" => %w[spending_summary improve_cash_flow],
      "ledger_reports" => %w[spending_summary improve_cash_flow]
    }.freeze
    NAVIGATION_LABELS = {
      "settings" => "billie.modules.nav.settings", "feature_library" => "billie.modules.library.nav",
      "add_sync" => "billie.modules.sections.add_sync", "statement_drafts" => "billie.modules.sections.statements",
      "audit_events" => "billie.ledger.activity.title", "reviews" => "billie.modules.sections.review_history",
      "dimensions" => "billie.ledger.nav.lists"
    }.freeze
    DEFAULT_SUGGESTIONS = %w[getting_started run_out_of_cash improve_cash_flow tax_deductible].freeze
    RECEIVABLE_SUGGESTIONS = %w[will_customer_pay collect_90_days riskiest_invoices bad_debt_exposure].freeze
    PAGE_FORMAT = /\A[a-z_]{1,40}\z/
    MAX_RECORD_ID = 2**63 - 1

    def self.page(value)
      value = value.to_s
      (PAGES.key?(value) || NAVIGATION_LABELS.key?(value)) ? value : "other"
    end

    def self.record_id(value)
      text = value.to_s
      return unless text.match?(/\A[1-9]\d{0,18}\z/)
      id = text.to_i
      id if id <= MAX_RECORD_ID
    end

    def initialize(user:, page:, record_id: nil)
      @user = user
      @page = self.class.page(page)
      @record_id = self.class.record_id(record_id)
    end

    attr_reader :page

    def suggestion_keys
      keys = PAGES.fetch(@page, DEFAULT_SUGGESTIONS)
      keys -= %w[explain_transaction] unless @page.in?(%w[transactions entries]) && @record_id
      keys -= RECEIVABLE_SUGGESTIONS unless Ai::FinancialReads.receivables_available?
      keys = DEFAULT_SUGGESTIONS if keys.empty?
      keys
    end

    def suggestions = suggestion_keys.map { |key| {key: key, text: I18n.t("billie.ask_billie_global.suggestions.#{key}")} }

    # What the panel shows next to "using your financial data": the page, and whether a record was found.
    def label = I18n.t(NAVIGATION_LABELS.fetch(@page) { "billie.ask_billie_global.pages.#{@page}" })

    # The minimized context sent to the provider (only with the person's financial-data permission).
    def to_h
      @to_h ||= {page: @page, today: @user.finance_today.iso8601, record: record}.compact
    end

    def record? = record.present?

    private

    def record
      return @record if defined?(@record)
      @record = (@record_id && resolve_record).presence
    end

    def resolve_record
      case @page
      when "transactions", "entries" then transaction
      when "accounts" then account
      when "budgets" then budget
      when "recurring_rules" then recurring
      when "receivable_invoices", "receivables" then receivable_invoice
      end
    end

    def transaction
      entry = @user.finance_transactions.live.find_by(id: @record_id)
      return unless entry
      {type: "transaction", booked_on: entry.booked_on.iso8601, amount: entry.amount.to_s("F"), kind: entry.kind, category: entry.category,
       currency: entry.source_currency.presence || entry.statement&.currency || entry.bank_account&.currency,
       description: safe(entry.description, 80), excluded: entry.excluded, flagged_for_tax_review: entry.tax_review}.compact
    end

    def account
      bank = @user.finance_bank_accounts.find_by(id: @record_id)
      return unless bank
      {type: "account", name: safe(bank.custom_name.presence || bank.name, 60), account_type: bank.account_type, currency: bank.currency,
       crypto: crypto_summary(bank)}.compact
    end

    # Minimized the same way the rest of this class is: a total and its freshness, never the
    # individual holdings/quantities/symbols (spec §16: never show an unavailable price as zero).
    def crypto_summary(bank)
      return unless bank.crypto_kind.present?
      base = Fx::Preferences.new(@user).read[:base_currency]
      rows = MarketData::Portfolio.for(@user, currency: base).rows.select { |r| r[:bank_account_id] == bank.id }
      return if rows.empty?
      complete = rows.all? { |r| r[:complete] }
      value = complete ? rows.sum(0.to_d) { |r| BigDecimal(r[:value].to_s) } : nil
      {value: value&.to_s("F"), currency: base, complete: complete, as_of: rows.filter_map { |r| r[:last_updated] }.max&.iso8601}.compact
    end

    def budget
      budget = @user.finance_budgets.find_by(id: @record_id)
      return unless budget
      {type: "budget", period: budget.period, amount: budget.amount.to_s("F"), scope: safe(budget.scope_label, 60), status: budget.status}.compact
    end

    def recurring
      rule = @user.finance_recurring_rules.find_by(id: @record_id)
      return unless rule
      {type: "recurring_entry", name: safe(rule.name, 60), frequency: rule.frequency, next_on: rule.next_on&.iso8601,
       amount: rule.template["amount"].to_s.presence, kind: rule.template["kind"]}.compact
    end

    # Workstream A's Receivables Risk Analysis, when present and switched on. The invoice is looked up
    # in the person's own analysis, never by id across people.
    def receivable_invoice
      return unless Ai::FinancialReads.receivables_available?
      result = Ai::FinancialReads.new(@user).call("billie_receivables_risk", {"invoice_id" => @record_id})
      invoice = result.dig(:data, :invoices)&.first
      return unless invoice
      {type: "receivable_invoice", invoice: invoice, probability_label: result.dig(:data, :probability_label)}
    end

    def safe(text, limit)
      text = text.to_s.squish.first(limit)
      text unless text.blank? || ProviderPrivacy.sensitive?(text)
    end
  end
end
