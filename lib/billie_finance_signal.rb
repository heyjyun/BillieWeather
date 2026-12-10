# frozen_string_literal: true

require "digest"

# The "this owner's money rows changed" signal (docs/campaigns/task-01/ARCHITECTURE.md §3).
#
# PostgreSQL statement-level triggers on every per-owner finance table that feeds a money figure append rows to
# finance_change_log. A trigger fires for every writer: Active Record saves, update_all / insert_all /
# delete_all, foreign-key cascades and SQL typed into a console, so no write path can skip the signal.
# The triggers only INSERT. They take no lock on any existing row, so they add no wait and no deadlock
# between writers, and they never reject a ledger write for a reason of their own.
#
# db/schema.rb cannot represent triggers or functions. They are therefore installed by .install!, which is
# idempotent and is run (a) after every schema load in the test environment (config/initializers/
# finance_materialization.rb), and (b) by `rake finance:materialization:install` where the owner enables the
# engine. A database without the current objects is reported by .verified? and the engine then computes
# every figure live: a missing signal can cost speed, never correctness.
#
# This file depends on nothing but a database connection (anything with #execute, #select_value,
# #select_rows, #quote and #transaction), so rake tasks and schema loading can use it before the
# application is initialized.
module BillieFinanceSignal
  PREFIX = "finance_mz"
  LOG = "finance_change_log"
  EPOCHS = "finance_materialization_epochs"

  # Per-owner tables (they carry user_id) whose rows feed a money figure, by domain. A change appends one
  # 'touch' row per owner and statement: the domain's revision moves, no materialized fact is invalidated.
  TOUCH = {
    "ledger" => %w[
      finance_profiles finance_books finance_settlements finance_settlement_allocations finance_transaction_links
      finance_account_currency_ledgers finance_payment_instruments
    ],
    "receipts" => %w[finance_receipts finance_receipt_matches],
    "planning" => %w[
      finance_budgets finance_budget_periods finance_budget_templates finance_recurring_rules
      finance_recurring_match_members finance_forecast_assumptions
    ],
    "assets" => %w[
      finance_fixed_assets finance_fixed_asset_valuations finance_fixed_asset_transactions finance_fixed_asset_cash_flows
      finance_fixed_asset_liabilities finance_fixed_asset_categories finance_crypto_holdings finance_loan_terms
      finance_loan_servicing_profiles finance_financing_scenarios finance_credit_facility_profiles
      finance_credit_facility_instruments
    ],
    "receivables" => %w[finance_receivable_customers finance_receivable_invoices finance_receivable_payments],
    "classification" => %w[
      finance_categories finance_custom_categories finance_category_settings finance_merchant_rules finance_merchants
      finance_projects finance_tags finance_tag_rules finance_tag_rule_suppressions finance_transaction_tags
      finance_account_categories finance_account_tags finance_user_institutions
    ],
    "accounting" => %w[finance_journal_entries finance_journal_lines finance_ledger_accounts]
  }.freeze

  # Child tables without user_id: {table => [domain, parent table that has user_id, child column]}.
  VIA = {
    "finance_currency_balances" => %w[ledger finance_bank_accounts bank_account_id],
    "finance_budget_allocations" => %w[planning finance_budgets budget_id],
    "finance_budget_goals" => %w[planning finance_budgets budget_id],
    "finance_loan_rate_periods" => %w[assets finance_loan_servicing_profiles profile_id]
  }.freeze

  # The three tables the materialized facts are computed from. Each has its own function below.
  LEDGER = %w[finance_transactions finance_bank_accounts finance_statements].freeze

  # finance_* tables that feed no money figure, each with the reason. A table that is in none of the lists
  # fails test/lib/billie_finance_signal_test.rb: a new finance table must be classified on purpose.
  EXCLUDED = {
    "finance_change_log" => "engine", "finance_materialization_states" => "engine", "finance_materialization_epochs" => "engine",
    "finance_account_period_facts" => "engine", "finance_flow_period_facts" => "engine", "finance_materialization_events" => "engine",
    "finance_flow_valued_facts" => "engine", "finance_flow_valued_periods" => "engine",
    "finance_fx_snapshots" => "global rate sheets: readers pin the sheet id", "finance_fx_sync_states" => "sync health",
    "finance_market_prices" => "global prices: readers pin the fetch time",
    "finance_audit_events" => "history of changes, not an input", "finance_budget_revisions" => "history of budget plans",
    "finance_budget_notifications" => "notices", "finance_assistant_messages" => "conversation",
    "finance_budget_period_restatements" => "history of budget period corrections: the writer touches finance_budgets",
    "finance_command_executions" => "command history", "finance_capture_tokens" => "credentials metadata",
    "finance_category_proposals" => "suggestions until accepted", "finance_classification_outcomes" => "classifier feedback",
    "finance_connected_accounts" => "no importer reads it", "finance_connection_events" => "connection log",
    "finance_institution_connections" => "connection state", "finance_forecast_feedbacks" => "feedback",
    "finance_forecast_outcomes" => "derived", "finance_forecast_snapshots" => "derived",
    "finance_insight_events" => "telemetry", "finance_insights" => "derived text",
    "finance_knowledge_revisions" => "classifier knowledge (users.finance_knowledge_version)",
    "finance_learning_events" => "classifier learning", "finance_learning_queues" => "classifier learning",
    "finance_learning_runs" => "classifier learning", "finance_learning_scopes" => "classifier learning",
    "finance_local_database_audits" => "device metadata", "finance_local_database_reports" => "device metadata",
    "finance_local_devices" => "device metadata", "finance_module_preference_mutations" => "preferences",
    "finance_module_preferences" => "preferences", "finance_organize_runs" => "run history",
    "finance_pending_accounting_posts" => "retry queue of the journal", "finance_journal_dirty_sources" => "outbox of the journal",
    "finance_journal_states" => "audit state of the journal", "finance_account_display_preferences" => "display only",
    "finance_fixed_asset_preferences" => "display only", "finance_sidebar_orders" => "display only",
    "finance_receivable_collection_events" => "derived", "finance_receivable_match_candidates" => "suggestions",
    "finance_receivable_prediction_feedbacks" => "feedback", "finance_receivable_prediction_snapshots" => "derived",
    "finance_report_definitions" => "report layout", "finance_report_exports" => "export history",
    "finance_report_signals" => "telemetry", "finance_report_snapshots" => "frozen client results",
    "finance_statement_drafts" => "not in the ledger until confirmed"
  }.freeze

  # Columns of finance_transactions that decide a materialized fact. An UPDATE that changes none of them
  # only moves the revision. Every other column is in TRANSACTION_DISPLAY_COLUMNS; the test fails when a
  # column is in neither list.
  TRANSACTION_FACT_COLUMNS = %w[
    user_id statement_id bank_account_id booked_on amount kind category excluded tax_review deleted_at
    superseded_by_id settled_into_id source_currency settled_amount settled_currency settlement_status
    bank_posting_status settlement_fx confirmed_fx
  ].freeze
  TRANSACTION_DISPLAY_COLUMNS = %w[
    id description created_at updated_at uuid original_description entry_origin category_source category_confidence
    category_model user_locked_fields note merchant_id project_id occurred_at_time recurring_rule_id recurring_on
    original_amount original_currency reconciliation_status settled_on payment_instrument_id reverses_transaction_id
  ].freeze

  DOMAINS = (TOUCH.keys + VIA.values.map(&:first)).uniq.freeze

  module_function

  def tables = (TOUCH.values.flatten + VIA.keys + LEDGER).freeze

  def classified = (tables + EXCLUDED.keys).freeze

  def trigger_names = %w[ins upd del trunc].map { |suffix| "#{PREFIX}_#{suffix}" }

  def expected_trigger_count = tables.size * trigger_names.size

  # {function name => CREATE OR REPLACE FUNCTION statement}
  def functions
    out = {
      "#{PREFIX}_touch" => touch_function,
      "#{PREFIX}_truncate" => truncate_function,
      "#{PREFIX}_transactions" => transactions_function,
      "#{PREFIX}_accounts" => structure_function("#{PREFIX}_accounts", %w[user_id currency]),
      "#{PREFIX}_statements" => structure_function("#{PREFIX}_statements", %w[user_id currency])
    }
    VIA.each { |table, (domain, parent, column)| out[via_name(table)] = via_function(via_name(table), domain, parent, column) }
    out
  end

  def function_for(table)
    case table
    when "finance_transactions" then "#{PREFIX}_transactions()"
    when "finance_bank_accounts" then "#{PREFIX}_accounts()"
    when "finance_statements" then "#{PREFIX}_statements()"
    else
      VIA.key?(table) ? "#{via_name(table)}()" : "#{PREFIX}_touch('#{TOUCH.find { |_, list| list.include?(table) }.first}')"
    end
  end

  def trigger_statements
    tables.flat_map do |table|
      call = function_for(table)
      [
        "CREATE OR REPLACE TRIGGER #{PREFIX}_ins AFTER INSERT ON #{table} REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION #{call}",
        "CREATE OR REPLACE TRIGGER #{PREFIX}_upd AFTER UPDATE ON #{table} REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION #{call}",
        "CREATE OR REPLACE TRIGGER #{PREFIX}_del AFTER DELETE ON #{table} REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION #{call}",
        "CREATE OR REPLACE TRIGGER #{PREFIX}_trunc AFTER TRUNCATE ON #{table} FOR EACH STATEMENT EXECUTE FUNCTION #{PREFIX}_truncate()"
      ]
    end
  end

  def statements = functions.values + trigger_statements

  # Changes whenever a function body, a trigger or the table lists change.
  def fingerprint = Digest::SHA256.hexdigest(statements.join("\n"))[0, 32]

  # Creates or replaces every function and trigger, removes ones this version no longer defines, and starts a
  # new epoch when anything changed, because writes made while a trigger was absent or different were not
  # recorded. Returns :current when the database already had exactly these objects, else :installed.
  def install!(connection)
    connection.transaction do
      connection.execute("SELECT pg_advisory_xact_lock(hashtextextended('#{PREFIX}:install', 0))")
      next :current if installed?(connection)
      statements.each { |sql| connection.execute(sql) }
      remove_obsolete(connection)
      connection.execute("COMMENT ON FUNCTION #{PREFIX}_truncate() IS #{connection.quote(comment)}")
      connection.execute("INSERT INTO #{EPOCHS} (reason) VALUES (#{connection.quote("signal installed #{fingerprint}")})")
      :installed
    end
  end

  # Removes every function and trigger. Facts built so far stop being trusted (new epoch) and the engine
  # computes live from then on.
  def uninstall!(connection)
    connection.transaction do
      connection.execute("SELECT pg_advisory_xact_lock(hashtextextended('#{PREFIX}:install', 0))")
      existing_triggers(connection).each { |name, table| connection.execute("DROP TRIGGER IF EXISTS #{name} ON #{table}") }
      existing_functions(connection).each { |name| connection.execute("DROP FUNCTION IF EXISTS #{name} CASCADE") }
      connection.execute("INSERT INTO #{EPOCHS} (reason) VALUES ('signal removed')")
    end
    :removed
  end

  # True when this database has exactly the objects of this version, all enabled, and this session fires
  # them (session_replication_role = origin). One catalog query.
  # A catalog lookup, named SCHEMA like Rails' own so that query logs and statement counters treat it as one.
  def installed?(connection)
    row = connection.select_rows(<<~SQL, "SCHEMA").first
      SELECT
        (SELECT d.description FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           LEFT JOIN pg_description d ON d.objoid = p.oid AND d.classoid = 'pg_proc'::regclass
          WHERE n.nspname = current_schema() AND p.proname = '#{PREFIX}_truncate' LIMIT 1),
        (SELECT COUNT(*) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = current_schema() AND NOT t.tgisinternal AND t.tgname LIKE '#{PREFIX}\\_%' AND t.tgenabled = 'O'),
        (SELECT COUNT(*) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = current_schema() AND NOT t.tgisinternal AND t.tgname LIKE '#{PREFIX}\\_%'),
        current_setting('session_replication_role')
    SQL
    description, enabled, total, role = row
    description == comment && enabled.to_i == expected_trigger_count && total.to_i == expected_trigger_count && role == "origin"
  end

  def comment = "billie finance signal #{fingerprint}"

  def existing_triggers(connection)
    connection.select_rows(<<~SQL)
      SELECT t.tgname, c.relname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = current_schema() AND NOT t.tgisinternal AND t.tgname LIKE '#{PREFIX}\\_%'
    SQL
  end

  def existing_functions(connection)
    connection.select_rows(<<~SQL).flatten
      SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = current_schema() AND p.proname LIKE '#{PREFIX}\\_%'
    SQL
  end

  def remove_obsolete(connection)
    wanted = tables
    existing_triggers(connection).each do |name, table|
      connection.execute("DROP TRIGGER #{name} ON #{table}") unless wanted.include?(table) && trigger_names.include?(name)
    end
    (existing_functions(connection) - functions.keys).each { |name| connection.execute("DROP FUNCTION #{name} CASCADE") }
  end

  def via_name(table) = "#{PREFIX}_via_#{table.delete_prefix("finance_")}"

  def touch_function
    <<~SQL
      CREATE OR REPLACE FUNCTION #{PREFIX}_touch() RETURNS trigger LANGUAGE plpgsql AS $fn$
      BEGIN
        IF TG_OP = 'INSERT' THEN
          INSERT INTO #{LOG} (user_id, domain, effect) SELECT DISTINCT user_id, TG_ARGV[0], 'touch' FROM new_rows WHERE user_id IS NOT NULL;
        ELSIF TG_OP = 'DELETE' THEN
          INSERT INTO #{LOG} (user_id, domain, effect) SELECT DISTINCT user_id, TG_ARGV[0], 'touch' FROM old_rows WHERE user_id IS NOT NULL;
        ELSE
          INSERT INTO #{LOG} (user_id, domain, effect)
            SELECT user_id, TG_ARGV[0], 'touch' FROM (SELECT user_id FROM new_rows UNION SELECT user_id FROM old_rows) owners WHERE user_id IS NOT NULL;
        END IF;
        RETURN NULL;
      END
      $fn$
    SQL
  end

  def via_function(name, domain, parent, column)
    owners = ->(rows) { "SELECT p.user_id FROM #{rows} r JOIN #{parent} p ON p.id = r.#{column}" }
    <<~SQL
      CREATE OR REPLACE FUNCTION #{name}() RETURNS trigger LANGUAGE plpgsql AS $fn$
      BEGIN
        IF TG_OP = 'INSERT' THEN
          INSERT INTO #{LOG} (user_id, domain, effect) SELECT DISTINCT user_id, '#{domain}', 'touch' FROM (#{owners.call("new_rows")}) owners;
        ELSIF TG_OP = 'DELETE' THEN
          INSERT INTO #{LOG} (user_id, domain, effect) SELECT DISTINCT user_id, '#{domain}', 'touch' FROM (#{owners.call("old_rows")}) owners;
        ELSE
          INSERT INTO #{LOG} (user_id, domain, effect)
            SELECT user_id, '#{domain}', 'touch' FROM (#{owners.call("new_rows")} UNION #{owners.call("old_rows")}) owners;
        END IF;
        RETURN NULL;
      END
      $fn$
    SQL
  end

  # A new epoch: TRUNCATE has no transition tables, so nothing says whose rows went.
  def truncate_function
    <<~SQL
      CREATE OR REPLACE FUNCTION #{PREFIX}_truncate() RETURNS trigger LANGUAGE plpgsql AS $fn$
      BEGIN
        INSERT INTO #{EPOCHS} (reason) VALUES ('truncate ' || TG_TABLE_NAME);
        RETURN NULL;
      END
      $fn$
    SQL
  end

  # finance_transactions: one 'keys' row per owner, account and booking month whose facts may have changed.
  # An UPDATE compares the old and the new row (paired by id) over TRANSACTION_FACT_COLUMNS; a row whose
  # id itself changed has no pair and is always logged. Rows without an account use account key 0.
  def transactions_function
    key = ->(row) { "#{row}.user_id, COALESCE(#{row}.bank_account_id, 0) AS account_key, date_trunc('month', #{row}.booked_on)::date AS period" }
    tuple = ->(row) { "(#{TRANSACTION_FACT_COLUMNS.map { |column| "#{row}.#{column}" }.join(", ")})" }
    <<~SQL
      CREATE OR REPLACE FUNCTION #{PREFIX}_transactions() RETURNS trigger LANGUAGE plpgsql AS $fn$
      BEGIN
        IF TG_OP = 'INSERT' THEN
          INSERT INTO #{LOG} (user_id, domain, effect, account_key, period)
            SELECT DISTINCT user_id, 'ledger', 'keys', account_key, period FROM (SELECT #{key.call("n")} FROM new_rows n) k;
        ELSIF TG_OP = 'DELETE' THEN
          INSERT INTO #{LOG} (user_id, domain, effect, account_key, period)
            SELECT DISTINCT user_id, 'ledger', 'keys', account_key, period FROM (SELECT #{key.call("o")} FROM old_rows o) k;
        ELSE
          INSERT INTO #{LOG} (user_id, domain, effect)
            SELECT user_id, 'ledger', 'touch' FROM (SELECT user_id FROM new_rows UNION SELECT user_id FROM old_rows) owners;
          INSERT INTO #{LOG} (user_id, domain, effect, account_key, period)
            SELECT user_id, 'ledger', 'keys', account_key, period FROM (
              SELECT #{key.call("o")} FROM old_rows o LEFT JOIN new_rows n ON n.id = o.id
               WHERE n.id IS NULL OR #{tuple.call("o")} IS DISTINCT FROM #{tuple.call("n")}
              UNION
              SELECT #{key.call("n")} FROM new_rows n LEFT JOIN old_rows o ON o.id = n.id
               WHERE o.id IS NULL OR #{tuple.call("o")} IS DISTINCT FROM #{tuple.call("n")}
            ) k;
        END IF;
        RETURN NULL;
      END
      $fn$
    SQL
  end

  # finance_bank_accounts and finance_statements: their `currency` is part of the denomination of every row
  # that points at them, so a change of it (or of the owner) invalidates all of the owner's facts ('all').
  # Any other change only moves the revision: opening balances, statement balances and dates are read from
  # these tables at read time and are never materialized.
  def structure_function(name, columns)
    tuple = ->(row) { "(#{columns.map { |column| "#{row}.#{column}" }.join(", ")})" }
    <<~SQL
      CREATE OR REPLACE FUNCTION #{name}() RETURNS trigger LANGUAGE plpgsql AS $fn$
      BEGIN
        IF TG_OP = 'INSERT' THEN
          INSERT INTO #{LOG} (user_id, domain, effect) SELECT DISTINCT user_id, 'ledger', 'touch' FROM new_rows;
        ELSIF TG_OP = 'DELETE' THEN
          INSERT INTO #{LOG} (user_id, domain, effect) SELECT DISTINCT user_id, 'ledger', 'touch' FROM old_rows;
        ELSE
          INSERT INTO #{LOG} (user_id, domain, effect)
            SELECT user_id, 'ledger', 'touch' FROM (SELECT user_id FROM new_rows UNION SELECT user_id FROM old_rows) owners;
          INSERT INTO #{LOG} (user_id, domain, effect)
            SELECT user_id, 'ledger', 'all' FROM (
              SELECT o.user_id FROM old_rows o LEFT JOIN new_rows n ON n.id = o.id
               WHERE n.id IS NULL OR #{tuple.call("o")} IS DISTINCT FROM #{tuple.call("n")}
              UNION
              SELECT n.user_id FROM new_rows n LEFT JOIN old_rows o ON o.id = n.id
               WHERE o.id IS NULL OR #{tuple.call("o")} IS DISTINCT FROM #{tuple.call("n")}
            ) owners;
        END IF;
        RETURN NULL;
      END
      $fn$
    SQL
  end
end
