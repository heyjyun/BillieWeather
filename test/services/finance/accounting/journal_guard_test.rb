require "test_helper"

# Guards of the journal outbox's coverage (docs/architecture/journal-consistency.md §4). Writes through Active
# Record are tracked by Finance::JournalSource whatever method they use, so the remaining ways to change a
# journal source without a marker are few and are enumerated here. Each test fails when a new one appears,
# with the instruction to follow.
class FinanceJournalGuardTest < ActiveSupport::TestCase
  SOURCES = Finance::Accounting::AutomaticPosting::SOURCES
  TABLES = (SOURCES.values.map { |model, _| model.table_name } + ["finance_settlement_allocations"]).freeze

  # Files that send SQL to a journal source table past Active Record, each with the reason no marker is needed
  # (or the note that it marks). Add a file here only with such a reason; otherwise call
  # Finance::Accounting::Outbox.mark in the same transaction.
  RAW_SQL = {
    "lib/billie_finance_signal.rb" => "defines triggers on the tables; writes only finance_change_log"
  }.freeze

  # Foreign keys through which PostgreSQL itself deletes or rewrites journal source rows. Rows that go with their
  # owner (users) or with a parent that the application only removes through destroy callbacks or DataDeletion
  # (which removes the journal first) need no marker; the audit's orphan check covers the rest.
  DATABASE_ACTIONS = {
    "finance_receivable_invoices.user_id→users" => "account deletion removes the book and its journal",
    "finance_receivable_payments.user_id→users" => "account deletion removes the book and its journal",
    "finance_receivable_invoices.customer_id,user_id→finance_receivable_customers" => "customers are removed only by DataDeletion, after their invoices and payments and the journal",
    "finance_transaction_links.from_transaction_id,user_id→finance_transactions" => "marked before the transaction is deleted (JournalSource::DEPENDENTS)",
    "finance_transaction_links.to_transaction_id,user_id→finance_transactions" => "marked before the transaction is deleted (JournalSource::DEPENDENTS)",
    "finance_receivable_payments.ledger_transaction_id→finance_transactions" => "marked before the transaction is deleted (JournalSource::DEPENDENTS)",
    "finance_receivable_payments.invoice_id,user_id→finance_receivable_invoices" => "marked before the invoice is deleted (JournalSource::DEPENDENTS)",
    "finance_settlement_allocations.transaction_id,user_id→finance_transactions" => "allocations are not a source; their settlements are marked before the transaction is deleted (JournalSource::DEPENDENTS)",
    "finance_settlement_allocations.settlement_id,user_id→finance_settlements" => "allocations are not a source; the settlement and its settled entries are marked before it is deleted (JournalSource::DEPENDENTS)",
    "finance_transactions.settled_into_id,user_id→finance_transactions" => "SET NULL on (settled_into_id, user_id) would null the NOT NULL user_id, so PostgreSQL refuses the delete; Settlements::Recorder.release_for_removal! clears settled_into_id first through a tracked update_all",
    "finance_transactions.merchant_id→finance_merchants" => "display-only column (BillieFinanceSignal::TRANSACTION_DISPLAY_COLUMNS, not in the fingerprint)",
    "finance_transactions.project_id→finance_projects" => "display-only column (not in the fingerprint)",
    "finance_transactions.recurring_rule_id→finance_recurring_rules" => "display-only column (not in the fingerprint)",
    "finance_settlements.source_statement_id→finance_statements" => "provenance only: not in the Settlement fingerprint"
  }.freeze

  test "every posted source model is tracked, and nothing else claims to be" do
    Rails.autoloaders.main.eager_load_dir(Rails.root.join("app/models/finance").to_s)
    including = ActiveRecord::Base.descendants.select { |model| model.include?(Finance::JournalSource) }.map(&:name)
    assert_equal SOURCES.keys.sort, including.sort, "a model that is posted to the journal includes Finance::JournalSource and is listed in AutomaticPosting::SOURCES"
    assert_equal SOURCES.keys.sort, Finance::Accounting::AutomaticPosting::SOURCE_DATES.keys.map(&:name).sort
    assert Finance::Category.include?(Finance::JournalDimension), "the category tree decides posting accounts (config/initializers/finance_journal.rb)"
    assert_kind_of Finance::JournalDimension::TrackedRelation, Finance::Category.all
    SOURCES.each_value do |model, _|
      assert model.column_names.include?("user_id"), "#{model} needs user_id: markers are attributed through it"
      [model.all, model.where(id: 0)].each { |relation| assert_kind_of Finance::JournalSource::TrackedRelation, relation }
    end
  end

  test "a column listed as irrelevant to the journal does not change a source fingerprint" do
    user = create(:onboarded_user)
    account = user.finance_bank_accounts.create!(name: "Guard", manual: true, account_type: "checking", currency: "USD")
    entry = Finance::Transaction.create!(user: user, bank_account: account, booked_on: Date.new(2026, 11, 16), description: "Guard", amount: -5,
      source_currency: "USD", kind: "expense", entry_origin: "manual")
    {entry => "Finance::Transaction", account => "Finance::BankAccount"}.each do |record, name|
      before = Finance::Accounting::AutomaticPosting.fingerprint(record)
      Finance::JournalSource::IGNORED_COLUMNS.fetch(name).each do |column|
        definition = record.class.columns_hash.fetch(column) { flunk "#{name}.#{column} no longer exists: remove it from IGNORED_COLUMNS" }
        current = record.class.find(record.id)
        value = case definition.type
        when :string, :text then (column == "entry_origin") ? "import" : "changed"
        when :integer, :bigint then current[column].to_i + 7
        when :decimal, :float then current[column].to_d + 7
        when :boolean then !current[column]
        when :datetime then Time.utc(2020, 1, 2, 3, 4, 5)
        when :date then Date.new(2020, 1, 2)
        when :time then "03:04:05"
        when :uuid then SecureRandom.uuid
        when :jsonb, :json then ["amount", "category"]
        else flunk "#{name}.#{column}: add a sample value for type #{definition.type}"
        end
        # Built as if read from the database: some listed columns are attr_readonly (original_description).
        copy = record.class.instantiate(current.attributes_before_type_cast.merge(column => value.is_a?(Array) ? value.to_json : value))
        assert_equal before, Finance::Accounting::AutomaticPosting.fingerprint(copy),
          "#{name}.#{column} changes what is posted: remove it from Finance::JournalSource::IGNORED_COLUMNS"
      end
    end
    assert_empty (BillieFinanceSignal::TRANSACTION_FACT_COLUMNS & Finance::JournalSource::IGNORED_COLUMNS.fetch("Finance::Transaction")),
      "a fact input (Task 01's classification) is always tracked"
  end

  test "SQL that writes a journal source table past Active Record is listed or marks" do
    pattern = /\b(UPDATE|INSERT\s+INTO|DELETE\s+FROM|TRUNCATE(\s+TABLE)?|MERGE\s+INTO|COPY)\s+"?(#{TABLES.join("|")})\b/i
    found = Dir[Rails.root.join("{app,lib,db/seeds*}/**/*.{rb,rake,erb}").to_s, Rails.root.join("db/seeds.rb").to_s].select do |path|
      File.read(path).match?(pattern)
    end.map { |path| Pathname(path).relative_path_from(Rails.root).to_s }
    assert_empty found - RAW_SQL.keys, "these files send SQL to a journal source table: call Finance::Accounting::Outbox.mark in the same transaction, or list the file in RAW_SQL with the reason no marker is needed"
    assert_empty RAW_SQL.keys - found - ["lib/billie_finance_signal.rb"], "listed files that no longer write such SQL"
  end

  test "foreign-key actions that change journal source rows inside the database are known" do
    connection = ActiveRecord::Base.connection
    actions = TABLES.flat_map do |table|
      connection.foreign_keys(table).select { |key| %i[cascade nullify].include?(key.on_delete) }
        .map { |key| "#{table}.#{Array(key.column).join(",")}→#{key.to_table}" }
    end
    assert_empty actions - DATABASE_ACTIONS.keys, "a database action now deletes or rewrites journal source rows without a marker: remove the source through Active Record (or mark it), or list the key in DATABASE_ACTIONS with the reason"
    assert_empty DATABASE_ACTIONS.keys - actions, "listed keys that no longer exist"
  end

  test "insert_all on a journal source preserves requested return columns" do
    user = create(:onboarded_user)
    row = {user_id: user.id, booked_on: Date.new(2026, 11, 16), amount: -5, kind: "expense", category: "Shopping", entry_origin: "manual",
           description: "Guard", original_description: "Guard", created_at: Time.current, updated_at: Time.current}
    uuid = Finance::Transaction.insert_all!([row], returning: [:uuid])
    assert_equal ["uuid"], uuid.columns
    assert_equal uuid.rows.sole.sole, Finance::Transaction.where(user_id: user.id).sole.uuid
    assert_equal %w[id uuid], Finance::Transaction.insert_all!([row], returning: [:id, :uuid]).columns
  end
end
