require "test_helper"
require Rails.root.join("test/support/data_lifecycle_seeder").to_s

# What "Delete my financial data" and "Delete my account" really do, table by table, against
# config/data_lifecycle.yml. Two synthetic people get one row in every table (DataLifecycleSeeder writes them
# from the schema, so a table added tomorrow is covered without anyone editing this file), plus real files on a
# receipt, a fixed asset and a feedback report. Then one of them deletes, and every table is read again.
class DataLifecycleDeletionTest < ActiveSupport::TestCase
  PASSWORD = "Gr33nCloud!Rain&2026"
  TABLES = YAML.load_file(Rails.root.join("config/data_lifecycle.yml")).fetch("tables").freeze
  UNSEEDED = TABLES.select { |_, entry| entry["unseeded"] }.keys.freeze
  # Columns that can hold a person's id, in any table.
  PERSON_COLUMN = /\A(user_id|owner_user_id|workspace_user_id|resource_owner_id|actor_id|rollback_actor_id|account_id|\w+_by_id)\z/
  # Tables whose `account_id` / `record_id`-like columns are not user ids.
  NOT_A_PERSON = {"finance_account_tags" => %w[account_id]}.freeze

  setup do
    @connection = ActiveRecord::Base.connection
    @person = User.create!(email: "fd10-a-#{SecureRandom.hex(4)}@example.com", password: PASSWORD, nickname: "Synthetic A")
    @other = User.create!(email: "fd10-b-#{SecureRandom.hex(4)}@example.com", password: PASSWORD, nickname: "Synthetic B")
    tables = @connection.tables - DataLifecycleSeeder::SKIPPED - UNSEEDED
    @seeded = DataLifecycleSeeder.new(@person)
    @rows = @seeded.seed!(tables)
    @other_seeded = DataLifecycleSeeder.new(@other)
    @other_rows = @other_seeded.seed!(tables)
  end

  # Whether the seeded row is still there: by id, or for a table without an id column (composite or natural
  # primary key) by its owner's user_id. nil when the table has neither, so nothing can be said about it.
  def exists?(table, id, owner_id)
    names = @connection.columns(table).map(&:name)
    column, value = if names.include?("id") then ["id", id]
    elsif names.include?("user_id") then ["user_id", owner_id]
    end
    return nil unless column
    @connection.select_value("SELECT 1 FROM #{@connection.quote_table_name(table)} WHERE #{@connection.quote_column_name(column)} = #{@connection.quote(value)} LIMIT 1").present?
  end

  def remaining(rows, owner_id) = rows.select { |table, id| table != "users" && exists?(table, id, owner_id) }.keys

  # Another person's seeded tables whose row can be checked, minus the ones still there.
  def removed(rows, owner_id) = rows.keys.reject { |table| table == "users" || exists?(table, rows[table], owner_id).nil? } - remaining(rows, owner_id)

  # {table => [columns]} where a person's id is still stored.
  def references_to(user_id)
    @connection.tables.each_with_object({}) do |table, found|
      columns = @connection.columns(table).select { |column| column.name.match?(PERSON_COLUMN) && %i[integer bigint].include?(column.type) }.map(&:name) - NOT_A_PERSON.fetch(table, [])
      hits = columns.select { |column| @connection.select_value("SELECT 1 FROM #{@connection.quote_table_name(table)} WHERE #{@connection.quote_column_name(column)} = #{Integer(user_id)} LIMIT 1") }
      found[table] = hits if hits.any?
    end
  end

  def attach(record_type, record_id, name)
    blob = ActiveStorage::Blob.create_and_upload!(io: StringIO.new("%PDF-1.4 synthetic #{SecureRandom.hex(8)}"), filename: "fd10.pdf", content_type: "application/pdf", service_name: :private_database)
    ActiveStorage::Attachment.create!(name: name, record_type: record_type, record_id: record_id, blob: blob)
    blob
  end

  def stored?(blob) = @connection.select_value("SELECT 1 FROM private_storage_files WHERE key = #{@connection.quote(blob.key)}").present?

  def delete_account(user) = AccountDeletion.new(user.reload, password: PASSWORD, confirmation: user.email)

  test "a synthetic row reaches every table except the ones the manifest says cannot be seeded" do
    assert_empty @seeded.failures, <<~MESSAGE
      The seeder could not write a row. Give the table's special values in DataLifecycleSeeder::OVERRIDES, or,
      if no row can exist in the product, say why with `unseeded:` in config/data_lifecycle.yml.
    MESSAGE
    assert_equal (@connection.tables - %w[schema_migrations ar_internal_metadata]).sort, (@rows.keys + UNSEEDED).sort
    # The second person fails only where a row is unique for the whole installation.
    assert_empty @other_seeded.failures.keys.reject { |table| TABLES.fetch(table)["owner"] == "none" || %w[finance_account_tags finance_learning_scopes finance_learning_events finance_learning_runs].include?(table) }
  end

  test "'Delete my financial data' removes exactly what the manifest says, and nothing of anyone else's" do
    # An expected payment that was matched to an entry: its foreign key used to stop the whole deletion.
    assert @connection.select_value("SELECT matched_transaction_id FROM finance_forecast_assumptions WHERE id = #{@rows.fetch("finance_forecast_assumptions")}").present?

    Finance::DataDeletion.call(user: @person)

    left = remaining(@rows, @person.id)
    should_go = @rows.keys.select { |table| TABLES.fetch(table)["data_deletion"] == "delete" }
    should_stay = @rows.keys.reject { |table| table == "users" || TABLES.fetch(table)["data_deletion"] == "delete" || exists?(table, @rows[table], @person.id).nil? }
    assert_empty left & should_go, "still there after 'Delete my financial data'"
    assert_empty should_stay - left, "removed by 'Delete my financial data', but the manifest says it is kept"
    # Tables without an id column: nothing of the person's is left.
    TABLES.select { |table, entry| entry["data_deletion"] == "delete" && entry["owner"] == "user_id" }.each_key do |table|
      assert_equal 0, @connection.select_value("SELECT COUNT(*) FROM #{table} WHERE user_id = #{@person.id}"), table
    end
    assert User.exists?(@person.id)
    assert_empty removed(@other_rows, @other.id), "another person's rows were removed"
  end

  test "'Delete my account' leaves no row and no reference to the person, and nothing of anyone else's is touched" do
    assert delete_account(@person).tap(&:call).error.nil?
    refute User.exists?(@person.id)

    kept = remaining(@rows, @person.id)
    assert_empty kept.select { |table| TABLES.fetch(table)["account_deletion"] == "delete" }, "still there after 'Delete my account'"
    references = references_to(@person.id)
    unexplained = references.reject { |table, _| TABLES.fetch(table)["note"].present? }
    assert_empty unexplained, "the deleted person's id is still stored"
    # What may keep the id is an operator record that says so in the manifest; nothing else.
    assert_empty references.keys - %w[billie_command_eval_runs billie_command_rule_events official_account_sync_runs]
    assert_empty removed(@other_rows, @other.id), "another person's rows were removed"
    assert User.exists?(@other.id)
  end

  test "files go with the records that own them: receipts and asset documents with the data, feedback files with the account" do
    receipt = attach("Finance::Receipt", @rows.fetch("finance_receipts"), "file")
    document = attach("Finance::FixedAsset", @rows.fetch("finance_fixed_assets"), "documents")
    feedback = attach("Feedback::Report", @rows.fetch("feedback_reports"), "attachments")
    others = attach("Finance::Receipt", @other_rows.fetch("finance_receipts"), "file")
    assert [receipt, document, feedback, others].all? { |blob| stored?(blob) }

    Finance::DataDeletion.call(user: @person)
    refute stored?(receipt)
    refute stored?(document)
    refute ActiveStorage::Blob.exists?(receipt.id) || ActiveStorage::Blob.exists?(document.id)
    assert stored?(feedback), "feedback belongs to the account, not to the financial data"

    assert delete_account(@person).tap(&:call).error.nil?
    refute stored?(feedback), "a deleted account's feedback file is still in storage"
    refute ActiveStorage::Blob.exists?(feedback.id)
    assert_equal 0, ActiveStorage::Attachment.where(blob_id: [receipt.id, document.id, feedback.id]).count
    assert stored?(others)
    assert ActiveStorage::Attachment.exists?(blob_id: others.id)
  end

  test "cached figures are cleared with the data" do
    cache = ActiveSupport::Cache::MemoryStore.new
    key = "finance:insight_suggestion:#{@person.id}"
    other_key = "finance:insight_suggestion:#{@other.id}"
    cache.write(key, {signal: "x", text: "Dining was 120.00 this month"})
    cache.write(other_key, {signal: "x", text: "other"})
    cache.write("#{Finance::CashFlowForecast::PROPHET_CACHE_NAMESPACE}/#{@person.id}/abc", [1])
    Finance::DataDeletion.clear_cached_forecasts(@person.id, cache: cache)
    assert_nil cache.read(key)
    assert_nil cache.read("#{Finance::CashFlowForecast::PROPHET_CACHE_NAMESPACE}/#{@person.id}/abc")
    assert cache.read(other_key)
  end

  test "a job that was queued for a deleted account does nothing" do
    book_id = @rows.fetch("finance_books")
    statement_id = @rows.fetch("finance_statements")
    assert delete_account(@person).tap(&:call).error.nil?
    before = references_to(@person.id)

    assert_nil FinanceKnowledgeJob.perform_now(@person.id, 1)
    assert_nil Finance::AccountingPostJob.perform_now(book_id, [["Finance::Transaction", 1]])
    assert_nil Finance::StatementPostJob.perform_now(book_id, statement_id)
    assert_nil Finance::ReconcileBookJob.perform_now(book_id)
    assert_equal 0, Finance::BudgetMaintenanceJob.perform_now(@person.id).fetch(:users)

    assert_equal before, references_to(@person.id)
    assert_empty remaining(@rows, @person.id).select { |table| TABLES.fetch(table)["account_deletion"] == "delete" }
  end
end
