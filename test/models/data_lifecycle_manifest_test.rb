require "test_helper"

# config/data_lifecycle.yml classifies every table: whose rows they are, what "Delete my financial data" and
# "Delete my account" do to them, how long they are kept, whether they are exported and whether they own files
# (docs/architecture/data-lifecycle.md). These tests fail when a table is added without an entry, and when the
# entry cannot be true of the code. What the deletion paths really do to rows is proved separately, with rows
# in every table: test/services/data_lifecycle_deletion_test.rb.
class DataLifecycleManifestTest < ActiveSupport::TestCase
  MANIFEST_PATH = Rails.root.join("config/data_lifecycle.yml")
  MANIFEST = YAML.load_file(MANIFEST_PATH).freeze
  TABLES = MANIFEST.fetch("tables").freeze
  INTERNAL = %w[schema_migrations ar_internal_metadata].freeze
  CLASSES = %w[financial derived ai_content ai_metadata preference device_registry security credits feedback account framework global].freeze
  # Columns that hold the id of a person, a workspace or a book.
  OWNER_COLUMNS = %w[user_id team_id book_id owner_user_id workspace_user_id resource_owner_id actor_id account_id membership_id].freeze

  def connection = ActiveRecord::Base.connection

  def schema_tables = connection.tables - INTERNAL

  def foreign_keys
    @foreign_keys ||= schema_tables.flat_map { |table| connection.foreign_keys(table).map { |fk| [table, fk.to_table, fk.on_delete] } }
  end

  # `roots` and every table that ON DELETE CASCADE reaches from them.
  def cascade_closure(roots)
    reached = roots.uniq
    loop do
      more = foreign_keys.select { |table, parent, on_delete| on_delete == :cascade && reached.include?(parent) && !reached.include?(table) }.map(&:first).uniq
      return reached if more.empty?
      reached.concat(more)
    end
  end

  test "every table in the schema is classified, and nothing is classified that does not exist" do
    missing = schema_tables - TABLES.keys
    assert_empty missing, <<~MESSAGE
      #{missing.join(", ")}: not in config/data_lifecycle.yml.
      Add one line per table under `tables:` saying whose rows they are and what happens to them, for example
        #{missing.first}: {owner: user_id, class: financial, data_deletion: delete, account_deletion: delete, retention: until_deleted, export: none}
      A table that holds a person's financial data must also be removed by Finance::DataDeletion (MODELS or
      RELATED_MODELS, or ON DELETE CASCADE from one of them); test/services/data_lifecycle_deletion_test.rb checks it.
      The field list is at the top of the file; the rules are in docs/architecture/data-lifecycle.md.
    MESSAGE
    assert_empty TABLES.keys - schema_tables, "config/data_lifecycle.yml names tables that are not in the schema"
  end

  test "every entry uses the declared vocabulary and explains what it keeps" do
    problems = TABLES.flat_map do |table, entry|
      list = []
      list << "class #{entry["class"].inspect}" unless CLASSES.include?(entry["class"])
      list << "owner is missing" if entry["owner"].to_s.empty?
      owned = entry["owner"] != "none"
      list << "data_deletion #{entry["data_deletion"].inspect}" unless (owned ? %w[delete keep] : ["n/a"]).include?(entry["data_deletion"])
      list << "account_deletion #{entry["account_deletion"].inspect}" unless entry["account_deletion"] == (owned ? "delete" : "n/a")
      list << "keep_reason is missing" if entry["data_deletion"] == "keep" && entry["keep_reason"].to_s.empty?
      list << "retention #{entry["retention"].inspect}" unless (%w[until_deleted none] + MANIFEST.fetch("retention_policies").keys).include?(entry["retention"])
      list << "export #{entry["export"].inspect}" unless (["none"] + MANIFEST.fetch("exports").keys).include?(entry["export"])
      list << "unknown fields #{(entry.keys - %w[owner class data_deletion account_deletion retention export files keep_reason unseeded note]).join(", ")}" if (entry.keys - %w[owner class data_deletion account_deletion retention export files keep_reason unseeded note]).any?
      list.map { |problem| "#{table}: #{problem}" }
    end
    assert_empty problems
  end

  test "a table that names a person, a workspace or a book has an owner, or a note saying why it has none" do
    unexplained = TABLES.select do |table, entry|
      next false unless entry["owner"] == "none" && entry["note"].to_s.empty? && schema_tables.include?(table)
      (connection.columns(table).map(&:name) & OWNER_COLUMNS).any? || foreign_keys.any? { |child, parent, _| child == table && %w[users teams finance_books].include?(parent) }
    end.keys
    # Framework tables whose `record_id` / `account_id` are polymorphic or third-party identifiers.
    assert_empty unexplained - %w[community_payment_methods], "owner: none needs a note for #{unexplained.join(", ")}"
    assert TABLES.fetch("community_payment_methods")["owner"] == "none"
  end

  test "an owner column exists, and a via: parent is itself owned" do
    problems = TABLES.filter_map do |table, entry|
      owner = entry["owner"]
      if owner.start_with?("via:")
        parent = TABLES[owner.delete_prefix("via:")]
        "#{table}: #{owner} is not an owned table" unless parent && parent["owner"] != "none"
      elsif owner != "none" && connection.columns(table).none? { |column| column.name == owner }
        "#{table}: no column #{owner}"
      end
    end
    assert_empty problems
  end

  test "'Delete my financial data' removes exactly the tables the manifest says it deletes" do
    roots = (Finance::DataDeletion::MODELS + Finance::DataDeletion::RELATED_MODELS).map(&:table_name) + Finance::DataDeletion::EXPLICIT_TABLES
    deleted_by_code = cascade_closure(roots)
    declared = TABLES.select { |_, entry| entry["data_deletion"] == "delete" }.keys
    assert_empty declared - deleted_by_code, "declared deleted, but Finance::DataDeletion does not reach them (add the model to MODELS or RELATED_MODELS)"
    assert_empty deleted_by_code - declared, "Finance::DataDeletion removes them, but the manifest says they are kept"
    assert_empty Finance::DataDeletion::RELATED_MODELS & Finance::DataDeletion::MODELS
  end

  test "every retention policy names a constant in the code with the declared value" do
    MANIFEST.fetch("retention_policies").each do |name, policy|
      constant = policy.fetch("constant").safe_constantize
      refute_nil constant, "#{name}: #{policy["constant"]} does not exist"
      assert_equal policy["seconds"], constant.to_i, name if policy["seconds"]
      assert_equal policy["value"], constant, name if policy["value"]
      assert TABLES.any? { |_, entry| entry["retention"] == name }, "#{name}: no table uses this policy"
    end
    assert_equal ["ai_usage_events"], TABLES.select { |_, entry| entry["retention"] == "ai_usage_90d" }.keys
    assert_equal %w[login_events login_history_access_events], TABLES.select { |_, entry| entry["retention"] == "login_5y" }.keys
  end

  test "every export names code that exists" do
    MANIFEST.fetch("exports").each { |name, constant| refute_nil constant.safe_constantize, "#{name}: #{constant} does not exist" }
  end

  test "every model with attached files is declared, with the attachment's name" do
    Rails.application.eager_load!
    attached = ActiveRecord::Base.descendants.reject(&:abstract_class?).select { |model| model.table_exists? && model.attachment_reflections.any? }
      .reject { |model| model.name.start_with?("ActiveStorage::", "ActionText::", "ActionMailbox::") }
      .to_h { |model| [model.table_name, model.attachment_reflections.keys.sort.join(",")] }
    declared = TABLES.select { |_, entry| entry["files"] }.transform_values { |entry| entry["files"] }
    assert_equal attached.sort.to_h, declared.sort.to_h
  end
end
