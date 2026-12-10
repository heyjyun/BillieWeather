# Puts one synthetic row for one person into every table it can, straight from the database schema, so the
# data-lifecycle tests (test/services/data_lifecycle_deletion_test.rb) cover tables nobody remembered to add
# to them. Values come from the column type, the CHECK constraints and the foreign keys; the few tables whose
# constraints cannot be satisfied that way get their values from OVERRIDES below.
#
# Rows are written with plain SQL (no models, no callbacks): the tests are about what the deletion paths do to
# rows that exist, however they came to exist.
class DataLifecycleSeeder
  SKIPPED = %w[schema_migrations ar_internal_metadata users].freeze
  USER_COLUMNS = %w[user_id owner_user_id workspace_user_id resource_owner_id actor_id].freeze

  # Column values the schema alone cannot tell us (multi-column CHECK constraints, formats).
  OVERRIDES = {
    "finance_bank_accounts" => {"manual" => true},
    "user_sessions" => {"created_at" => Time.utc(2026, 12, 1), "expires_at" => Time.utc(2027, 12, 1)},
    "finance_settlements" => {"rate_source" => "none"},
    "finance_transaction_links" => {"to_transaction_id" => nil},
    "finance_module_preferences" => {"module_key" => "budgets"},
    "finance_statements" => {"transaction_count" => 1},
    "finance_learning_scopes" => {"scope_key" => "tenant/fd10", "active_learning_run_id" => nil, "active_learning_source" => nil, "learning_lease_expires_at" => nil},
    "finance_receivable_match_candidates" => {"resulting_payment_id" => nil},
    # A platform application of the person's team is created together with its agent user
    # (Platform::Application); a bare row is not a state the product can reach. This one is nobody's.
    "oauth_applications" => {"team_id" => nil}
  }.freeze

  attr_reader :rows, :failures

  def initialize(user, connection: ActiveRecord::Base.connection)
    @user = user
    @c = connection
    @hex = SecureRandom.hex(32) # one value per seeded person: digests are unique
    @rows = {"users" => user.id}
    @failures = {}
    @fks = Hash.new { |hash, table| hash[table] = @c.foreign_keys(table) }
    @checks = allowed_values
  end

  # Inserts one row per table, parents before children (several passes). Returns {table => id} for the rows
  # it made; `failures` holds the tables it could not fill and why.
  def seed!(tables = @c.tables - SKIPPED, passes: 6)
    pending = parents_first(tables)
    passes.times do
      pending.dup.each do |table|
        @c.transaction(requires_new: true) { @rows[table] = insert(table) }
        pending.delete(table)
        @failures.delete(table)
      rescue ActiveRecord::StatementInvalid, ArgumentError => error
        @failures[table] = error.message.lines.first.to_s.strip.first(200)
      end
    end
    @rows
  end

  private

  # Parents before children, so an optional foreign key points at a real row whenever one can exist.
  def parents_first(tables)
    ordered = []
    visit = lambda do |table, trail|
      next if ordered.include?(table) || trail.include?(table) || !tables.include?(table)
      @fks[table].each { |fk| visit.call(fk.to_table, trail + [table]) }
      ordered << table
    end
    tables.sort.each { |table| visit.call(table, []) }
    ordered
  end

  def insert(table)
    columns = @c.columns(table)
    values = columns.to_h { |column| [column.name, value_for(table, column)] }.reject { |_, value| value == :default }
    has_id = columns.any? { |column| column.name == "id" }
    sql = "INSERT INTO #{@c.quote_table_name(table)} (#{values.keys.map { |name| @c.quote_column_name(name) }.join(", ")}) " \
      "VALUES (#{values.values.map { |value| @c.quote(value) }.join(", ")}) RETURNING #{has_id ? "id" : "1"}"
    @c.select_value(sql)
  end

  def value_for(table, column)
    name = column.name
    override = OVERRIDES[table]
    return override[name] if override&.key?(name)
    return @hex if table == "finance_fx_snapshots" && name == "id"
    return %({"id":"#{@hex}","rates":{}}) if table == "finance_fx_snapshots" && name == "payload"
    return rand(900_000..999_999) if table == "billie_credit_policy_versions" && name == "version"
    return :default if name == "id" && (column.default_function || column.serial?)
    return @user.id if USER_COLUMNS.include?(name)
    @fks[table].each do |fk|
      pair = Array(fk.column).zip(Array(fk.primary_key)).find { |own, _| own == name }
      next unless pair
      parent = @rows[fk.to_table]
      return ((pair.last == "id") ? parent : @c.select_value("SELECT #{@c.quote_column_name(pair.last)} FROM #{@c.quote_table_name(fk.to_table)} WHERE id = #{@c.quote(parent)}")) if parent
      return nil if column.null
      raise ArgumentError, "needs a #{fk.to_table} row first"
    end
    allowed = @checks.dig(table, name)
    return :default if !column.default.nil? || column.default_function
    return nil if column.null
    return ((allowed == @hex) ? SecureRandom.hex(32) : allowed) if allowed
    return "USD" if name.include?("currency") && column.limit == 3
    case column.sql_type_metadata.type
    when :string, :text then (column.limit && column.limit < 14) ? SecureRandom.hex(8).first([column.limit, 8].min) : "fd10-#{SecureRandom.hex(4)}"
    when :integer, :bigint, :decimal, :float then 1
    when :boolean then false
    when :datetime, :timestamptz then Time.current
    when :date then Date.current
    when :jsonb, :json then "{}"
    when :uuid then SecureRandom.uuid
    when :binary then "x"
    when :inet then "127.0.0.1"
    else raise ArgumentError, "no synthetic value for #{table}.#{name} (#{column.sql_type})"
    end
  end

  # The first value each CHECK constraint allows for a column: `col = ANY (ARRAY['a', ...])`, `col = 'a'`,
  # or a value of the shape a format check asks for (64 hex characters, a three-letter currency code).
  def allowed_values
    found = Hash.new { |hash, table| hash[table] = {} }
    @c.select_rows("SELECT conrelid::regclass::text, pg_get_constraintdef(oid) FROM pg_constraint WHERE contype = 'c'").each do |table, definition|
      definition.scan(/\(*"?(\w+)"?\)*(?:::\w+(?: varying)?)* = ANY \(+ARRAY\[\(*'([^']*)'/) { |column, value| found[table][column] ||= value }
      definition.scan(/\(*"?(\w+)"?\)*(?:::\w+(?: varying)?)* = '([^']*)'/) { |column, value| found[table][column] ||= value }
      definition.scan(/\(*"?(\w+)"?\)*(?:::\w+(?: varying)?)* ~ '\^\[0-9a-f\]\{64\}\$'/) { |column, _| found[table][column] = @hex }
      definition.scan(/\(*"?(\w+)"?\)*(?:::\w+(?: varying)?)* ~ '\^\[A-Z\]\{3\}\$'/) { |column, _| found[table][column] = "USD" }
    end
    found
  end
end
