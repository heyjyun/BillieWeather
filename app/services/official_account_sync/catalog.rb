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
    TABLES = {
      "profile" => entry(Finance::Profile, "", "currency current_balance tax_country tax_profile balance_source balance_as_of cash_on_hand cash_on_hand_on"),
      "books" => entry(Finance::Book, "uuid", "uuid name base_currency book_type month_start_day default_book archived_at fx_auto_refresh fx_show_original fx_show_change"),
      "accounts" => entry(Finance::BankAccount, "uuid", "uuid identity_key bank_name name last4 kind custom_name account_type currency opening_balance opening_balance_on credit_limit statement_day due_day include_in_net_worth note sort_order archived_at manual balance_pending balance_snapshot account_subtype"),
      "currency_balances" => entry(Finance::Fx::Portfolio::Pocket, "bank_account_id currency observed_on", "bank_account_id currency observed_on amount", bank_account_id: "accounts"),
      "merchants" => entry(Finance::Merchant, "uuid", DIMENSION),
      "projects" => entry(Finance::Project, "uuid", DIMENSION),
      "tags" => entry(Finance::Tag, "uuid", DIMENSION),
      "categories" => entry(Finance::Category, "name", "name system_key category_kind sort_order hidden expanded parent_id", parent_id: "categories"),
      "merchant_rules" => entry(Finance::MerchantRule, "merchant_key income", "merchant_key income category"),
      "budgets" => entry(Finance::Budget, "uuid", "uuid period category project_id amount alert_percent", project_id: "projects"),
      "statements" => entry(Finance::Statement, "sha256", "sha256 filename currency transaction_count closing_balance closing_balance_on bank_account_id balance_observed_on", bank_account_id: "accounts"),
      "recurring_rules" => entry(Finance::RecurringRule, "uuid", "uuid name template frequency interval start_on end_on next_on auto_post paused"),
      "transactions" => entry(Finance::Transaction, "uuid", "uuid statement_id booked_on description amount category tax_review excluded kind original_description bank_account_id entry_origin deleted_at category_source category_confidence category_model user_locked_fields note merchant_id project_id occurred_at_time recurring_rule_id recurring_on superseded_by_id source_currency settlement_fx confirmed_fx",
        statement_id: "statements", bank_account_id: "accounts", merchant_id: "merchants", project_id: "projects", recurring_rule_id: "recurring_rules", superseded_by_id: "transactions"),
      "transaction_tags" => entry(Finance::TransactionTag, "transaction_id tag_id", "transaction_id tag_id", transaction_id: "transactions", tag_id: "tags"),
      "links" => entry(Finance::TransactionLink, "uuid", "uuid link_type from_transaction_id to_transaction_id amount status decided_by fx_details", from_transaction_id: "transactions", to_transaction_id: "transactions"),
      "customers" => entry(Finance::ReceivableCustomer, "uuid", "uuid name note archived_at"),
      "invoices" => entry(Finance::ReceivableInvoice, "uuid", "uuid customer_id number currency amount issued_on due_on status paid_on collection_hold_until hold_reason written_off_on written_off_amount write_off_reason note", customer_id: "customers"),
      "payments" => entry(Finance::ReceivablePayment, "uuid", "uuid invoice_id amount received_on note ledger_transaction_id", invoice_id: "invoices", ledger_transaction_id: "transactions"),
      "receipts" => entry(Finance::Receipt, "uuid", "uuid source status filename content_type byte_size sha256 extraction_engine ocr_text extraction issues merchant_name purchased_on purchased_at_time total subtotal tax tip discount currency direction payment_method card_last4 receipt_number category line_items confirmed_fields reviewed_at bank_account_id transaction_id duplicate_of_id", bank_account_id: "accounts", transaction_id: "transactions", duplicate_of_id: "receipts"),
      "matches" => entry(Finance::ReceiptMatch, "uuid", "uuid receipt_id transaction_id status level score reasons group_key decided_by decided_at", receipt_id: "receipts", transaction_id: "transactions")
    }.freeze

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

    def self.selection(names)
      raise Refused, "Select at least one recognized dataset." unless names.is_a?(Array) && names.any? && (names - TABLES.keys).empty?
      TABLES.keys & names
    end
  end
end
