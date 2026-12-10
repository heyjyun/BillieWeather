module OfficialAccountSync
  # Source and destination generate their own database IDs. References travel as account-scoped
  # business keys. The list is deliberately explicit so new identity, device, and secret fields
  # can never enter an archive through a schema change.
  module Catalog
    Definition = Data.define(:model, :keys, :fields, :references)
    def self.entry(model, keys, fields, references = {})
      Definition.new(model, keys.split, fields.split, references.stringify_keys)
    end

    DIMENSION = "uuid name note sort_order archived_at"
    # The multi-currency lifecycle of an entry (docs/architecture/multi-currency-ledger.md §3, §5). An entry
    # without these fields would arrive as posted, live and unsettled, so they are part of every transaction row.
    LIFECYCLE = "original_amount original_currency bank_posting_status settlement_status reconciliation_status settled_amount settled_currency settled_on settled_into_id reverses_transaction_id payment_instrument_id"
    TABLES = {
      "profile" => entry(Finance::Profile, "", "currency current_balance tax_country tax_profile balance_source balance_as_of cash_on_hand cash_on_hand_on"),
      "books" => entry(Finance::Book, "uuid", "uuid name base_currency book_type month_start_day default_book archived_at fx_auto_refresh fx_show_original fx_show_change"),
      "accounts" => entry(Finance::BankAccount, "uuid", "uuid identity_key bank_name name last4 kind custom_name account_type currency opening_balance opening_balance_on credit_limit statement_day due_day include_in_net_worth note sort_order archived_at manual balance_pending balance_snapshot account_subtype crypto_kind balance_source"),
      # One subledger per account and currency. The destination may already hold the row under another UUID (it
      # opens the primary one itself), so the pair is the business key. ledger_account_id belongs to the
      # destination's own Business journal and stays local.
      "currency_ledgers" => entry(Finance::AccountCurrencyLedger, "bank_account_id currency_code", "bank_account_id currency_code uuid status origin", bank_account_id: "accounts"),
      "payment_instruments" => entry(Finance::PaymentInstrument, "uuid", "uuid bank_account_id instrument_type label last4 identity_key archived_at", bank_account_id: "accounts"),
      "currency_balances" => entry(Finance::Fx::Portfolio::Pocket, "bank_account_id currency observed_on", "bank_account_id currency observed_on amount", bank_account_id: "accounts"),
      "merchants" => entry(Finance::Merchant, "uuid", DIMENSION),
      "projects" => entry(Finance::Project, "uuid", DIMENSION),
      "tags" => entry(Finance::Tag, "uuid", DIMENSION),
      "categories" => entry(Finance::Category, "name", "name system_key category_kind sort_order hidden expanded parent_id", parent_id: "categories"),
      "merchant_rules" => entry(Finance::MerchantRule, "merchant_key income", "merchant_key income category"),
      "budgets" => entry(Finance::Budget, "uuid", "uuid period category project_id amount alert_percent", project_id: "projects"),
      "statements" => entry(Finance::Statement, "sha256", "sha256 filename currency transaction_count closing_balance closing_balance_on bank_account_id balance_observed_on", bank_account_id: "accounts"),
      "recurring_rules" => entry(Finance::RecurringRule, "uuid", "uuid name template frequency interval start_on end_on next_on auto_post paused"),
      "transactions" => entry(Finance::Transaction, "uuid", "uuid statement_id booked_on description amount category tax_review excluded kind original_description bank_account_id entry_origin deleted_at category_source category_confidence category_model user_locked_fields note merchant_id project_id occurred_at_time recurring_rule_id recurring_on superseded_by_id source_currency settlement_fx confirmed_fx #{LIFECYCLE}",
        statement_id: "statements", bank_account_id: "accounts", merchant_id: "merchants", project_id: "projects", recurring_rule_id: "recurring_rules", superseded_by_id: "transactions",
        settled_into_id: "transactions", reverses_transaction_id: "transactions", payment_instrument_id: "payment_instruments"),
      "transaction_tags" => entry(Finance::TransactionTag, "transaction_id tag_id", "transaction_id tag_id", transaction_id: "transactions", tag_id: "tags"),
      "links" => entry(Finance::TransactionLink, "uuid", "uuid link_type from_transaction_id to_transaction_id amount status decided_by fx_details", from_transaction_id: "transactions", to_transaction_id: "transactions"),
      "settlements" => entry(Finance::Settlement, "uuid", "uuid bank_account_id account_currency_ledger_id settled_amount settled_currency settlement_date effective_fx_rate rate_from_currency rate_source fee_amount status reverses_settlement_id bank_reference source_statement_id source_transaction_id source_document_reference decided_by fingerprint",
        bank_account_id: "accounts", account_currency_ledger_id: "currency_ledgers", reverses_settlement_id: "settlements", source_statement_id: "statements", source_transaction_id: "transactions"),
      "settlement_allocations" => entry(Finance::SettlementAllocation, "settlement_id transaction_id", "settlement_id transaction_id settled_amount original_amount final prior_lifecycle", settlement_id: "settlements", transaction_id: "transactions"),
      "customers" => entry(Finance::ReceivableCustomer, "uuid", "uuid name note archived_at"),
      "invoices" => entry(Finance::ReceivableInvoice, "uuid", "uuid customer_id number currency amount issued_on due_on status paid_on collection_hold_until hold_reason written_off_on written_off_amount write_off_reason note promised_payment_on promised_payment_amount promise_recorded_on", customer_id: "customers"),
      "payments" => entry(Finance::ReceivablePayment, "uuid", "uuid invoice_id amount received_on note ledger_transaction_id", invoice_id: "invoices", ledger_transaction_id: "transactions"),
      "receipts" => entry(Finance::Receipt, "uuid", "uuid source status filename content_type byte_size sha256 extraction_engine ocr_text extraction issues merchant_name purchased_on purchased_at_time total subtotal tax tip discount currency direction payment_method card_last4 receipt_number category line_items confirmed_fields reviewed_at bank_account_id transaction_id duplicate_of_id", bank_account_id: "accounts", transaction_id: "transactions", duplicate_of_id: "receipts"),
      "matches" => entry(Finance::ReceiptMatch, "uuid", "uuid receipt_id transaction_id status level score reasons group_key decided_by decided_at", receipt_id: "receipts", transaction_id: "transactions")
    }.freeze

    # Every column of a covered table is either a transferred field above or listed here with the reason it stays
    # local. test/services/official_account_sync_lifecycle_test.rb fails when a migration adds a column to a covered
    # table, or a finance_* table, that is in neither list, so nothing leaves the transfer silently.
    LOCAL_COLUMNS = %w[id user_id created_at updated_at].freeze
    EXCLUDED_COLUMNS = {
      "profile" => {"assistant_state" => "local assistant workflow state"},
      "accounts" => {
        "global_institution_id" => "environment-local institution catalog id",
        "user_institution_id" => "references finance_user_institutions, which is not transferred",
        "account_category_id" => "references finance_account_categories, which is not transferred",
        "category_auto_assigned" => "goes with account_category_id"
      },
      "currency_ledgers" => {"ledger_account_id" => "the destination's own chart of accounts (Business journal)"},
      "budgets" => {
        **%w[name purpose method status currency parent_budget_id view_preference method_inputs period_config starts_on ends_on
          scope_rules rollover_policy notification_preferences automation source_template].to_h do |column|
          [column, "budget planning v2: not yet portable (with finance_budget_periods, _allocations, _goals, _revisions)"]
        end
      },
      "payments" => {"client_request_id" => "local request idempotency key"},
      "receipts" => {"client_request_id" => "local request idempotency key"}
    }.transform_values(&:freeze).freeze

    # finance_* tables outside the portable ledger. "derived": rebuilt at the destination from the transferred
    # ledger. "local": one environment's or device's operational, audit, preference or workflow state. "not portable
    # yet": account data this transfer does not carry; the destination keeps its own (ACCOUNT_DATA_SYNC.md).
    EXCLUDED_TABLES = {
      "derived" => %w[account_period_facts flow_period_facts flow_valued_facts flow_valued_periods journal_entries journal_lines
        journal_dirty_sources journal_states ledger_accounts pending_accounting_posts materialization_epochs materialization_events materialization_states
        report_snapshots report_signals insights insight_events forecast_snapshots forecast_outcomes budget_notifications
        budget_period_restatements receivable_prediction_snapshots fx_snapshots fx_sync_states market_prices],
      "local" => %w[account_display_preferences sidebar_orders module_preferences module_preference_mutations category_settings
        fixed_asset_preferences audit_events change_log command_executions assistant_messages capture_tokens connected_accounts
        connection_events institution_connections local_devices local_database_audits local_database_reports statement_drafts
        organize_runs learning_events learning_queues learning_runs learning_scopes classification_outcomes category_proposals
        knowledge_revisions report_exports forecast_feedbacks receivable_prediction_feedbacks receivable_match_candidates],
      "not portable yet" => %w[account_categories account_tags user_institutions budget_periods budget_allocations budget_goals
        budget_revisions budget_templates custom_categories crypto_holdings credit_facility_instruments credit_facility_profiles
        financing_scenarios fixed_assets fixed_asset_categories fixed_asset_cash_flows fixed_asset_liabilities
        fixed_asset_transactions fixed_asset_valuations forecast_assumptions loan_terms loan_rate_periods loan_servicing_profiles
        recurring_match_members report_definitions tag_rules tag_rule_suppressions receivable_collection_events]
    }.transform_values { |names| names.map { |name| "finance_#{name}" }.freeze }.freeze

    # Fields that may be absent from a row and are left out of new archives when the owner turns them off
    # (docs/architecture/ocr/OCR_TEXT_PROTECTION_PLAN.md, step 6). BILLIE_TRANSFER_RECEIPT_OCR_TEXT=0 stops
    # exporting finance_receipts.ocr_text and ignores it on import; unset or "1" keeps today's behaviour.
    # Rows with and without the field are always accepted, so archives from before and after the switch both import.
    OPTIONAL_FIELDS = {"receipts" => %w[ocr_text]}.freeze

    def self.optional_fields_exported? = ENV["BILLIE_TRANSFER_RECEIPT_OCR_TEXT"].to_s != "0"

    def self.export_fields(name)
      fields = TABLES.fetch(name).fields
      optional_fields_exported? ? fields : fields - OPTIONAL_FIELDS.fetch(name, [])
    end

    def self.accepts_fields?(name, keys)
      fields = TABLES.fetch(name).fields
      sorted = keys.sort
      sorted == fields.sort || sorted == (fields - OPTIONAL_FIELDS.fetch(name, [])).sort
    end

    # True when every row carries exactly the fields this release transfers. Rows written by an older release
    # (a stored preview or backup) fail it and are refused instead of being completed with column defaults.
    def self.current_rows?(groups)
      groups.is_a?(Hash) && groups.all? do |name, rows|
        TABLES.key?(name) && rows.is_a?(Array) && rows.all? { |row| row.is_a?(Hash) && accepts_fields?(name, row.keys) }
      end
    end

    def self.selection(names)
      raise Refused, "Select at least one recognized dataset." unless names.is_a?(Array) && names.any? && (names - TABLES.keys).empty?
      TABLES.keys & names
    end
  end
end
