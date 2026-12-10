#!/usr/bin/env ruby
# frozen_string_literal: true

# Decides whether a pending Rails migration may be applied to Neon `development` without review
# (ops/dev-update.sh, stage 3). Allowlist, fail closed: a migration is auto-applicable only if every
# statement that `db:migrate` runs is a known-additive schema operation that cannot reject existing
# rows, rewrite a table, remove or relax anything, or change data. Anything else, including anything
# this script does not recognize or cannot parse, stops the update for review with the reason.
#
#   ruby ops/migration_safety.rb FILE...          one line per file: "<file>: additive" or "<file>: review: <reasons>"
#   ruby ops/migration_safety.rb --json FILE...   the same as JSON
#
# Exit 0 when every file is additive, 1 when any needs review, 2 on usage errors.
# Parsing uses Prism (bundled with Ruby 3.4+), so strings, heredocs and blocks are read as Ruby reads them.
#
# Additive (auto-applied):
#   create_table (without force:) and create_join_table, with any column, index, reference,
#     check/unique/exclusion constraint or foreign key inside the block
#   add_column, add_reference/add_belongs_to, add_timestamps, change_table with only additions:
#     nullable (no null: option, or the literal null: true), or the literal null: false with a literal
#     non-nil default; any other null: value (nil, (false), !true, a constant, an expression) needs
#     review. On an existing table a volatile default (a lambda), a stored generated column, or a
#     :primary_key/:serial/:bigserial column rewrites or fills the table and needs review
#   add_index: non-unique; unique only on a table created, or on columns added, in this migration.
#     A column or table added with if_not_exists:, or inside an *_exists? guard, may already exist with
#     rows, so it does not count as new outside that guard (VL2-3)
#   add_check_constraint / add_foreign_key: on a table created, or on columns added, in this migration
#   create_enum, add_enum_value, change_column_comment, change_table_comment, say, say_with_time,
#   disable_ddl_transaction!, reversible/up_only blocks (their up direction is judged), and if/unless
#   guards whose condition is only *_exists? checks
# `def down` and `dir.down` are not judged: db:migrate never runs them.
require "json"
require "prism"

module MigrationSafety
  COLUMN_TYPES = %i[
    bigint binary bit bit_varying boolean box cidr circle citext column date datetime daterange decimal enum
    float hstore inet int4range int8range integer interval json jsonb line lseg ltree macaddr money numeric
    numrange oid path point polygon primary_key serial bigserial smallint string text time timestamp
    timestamptz tsrange tstzrange tsvector uuid virtual xml
  ].freeze
  NEW_TABLE_EXTRAS = %i[
    references belongs_to timestamps index check_constraint foreign_key unique_constraint exclusion_constraint
  ].freeze
  # Removing, renaming, relaxing or rewriting: never additive. The reason is reported as written.
  DESTRUCTIVE = {
    drop_table: "drops a table", drop_join_table: "drops a table", drop_enum: "drops an enum",
    remove_column: "removes a column", remove_columns: "removes columns", remove_timestamps: "removes columns",
    remove_reference: "removes a reference column", remove_belongs_to: "removes a reference column",
    remove_index: "removes an index (uniqueness or performance guarantees older code relies on)",
    remove_check_constraint: "removes or relaxes a check constraint",
    remove_foreign_key: "removes a foreign key",
    remove_unique_constraint: "removes a unique constraint", remove_exclusion_constraint: "removes a constraint",
    rename_table: "renames a table", rename_column: "renames a column", rename_index: "renames an index",
    rename_enum: "renames an enum", rename_enum_value: "renames an enum value",
    change_column: "changes a column type or definition (may rewrite the table)",
    change_column_null: "changes a column's NULL constraint (relaxing lets older code see NULLs; tightening fails on existing rows)",
    change_column_default: "changes a column default (older code writes the new value)",
    execute: "runs raw SQL", exec_query: "runs raw SQL", exec_update: "runs raw SQL", exec_delete: "runs raw SQL",
    exec_insert: "runs raw SQL", insert: "writes data", update: "writes data", delete: "deletes data",
    select_all: "reads data with raw SQL", select_one: "reads data with raw SQL", select_value: "reads data with raw SQL",
    select_values: "reads data with raw SQL", select_rows: "reads data with raw SQL",
    revert: "reverts an earlier migration (removals)", enable_extension: "enables a database extension",
    disable_extension: "disables a database extension", create_schema: "creates a schema", drop_schema: "drops a schema",
    validate_check_constraint: "validates a constraint against existing rows",
    validate_foreign_key: "validates a foreign key against existing rows",
    transaction: "runs a transaction block", safety_assured: "bypasses safety checks"
  }.freeze
  TABLE_CHANGE_DESTRUCTIVE = {
    remove: "removes a column", remove_references: "removes a reference column",
    remove_belongs_to: "removes a reference column", remove_index: "removes an index",
    remove_timestamps: "removes columns", rename: "renames a column", rename_index: "renames an index",
    change: "changes a column type or definition", change_default: "changes a column default",
    change_null: "changes a column's NULL constraint", remove_check_constraint: "removes or relaxes a check constraint",
    remove_foreign_key: "removes a foreign key", remove_unique_constraint: "removes a unique constraint",
    remove_exclusion_constraint: "removes a constraint"
  }.freeze
  EXISTS_PREDICATES = %i[
    table_exists? column_exists? index_exists? index_name_exists? foreign_key_exists? check_constraint_exists?
    view_exists? enum_exists? extension_enabled?
  ].freeze
  SQL_WORDS = %w[
    and or not null is in any all some array between like ilike similar to true false case when then else end
    coalesce nullif length char_length octet_length btrim ltrim rtrim trim lower upper jsonb_typeof json_typeof
    jsonb_array_length array_length cardinality text varchar character varying integer int bigint smallint numeric
    decimal boolean bool date timestamp time zone interval jsonb json uuid abs greatest least distinct from
    escape position substring left right regexp_like isfinite
  ].freeze

  Result = Struct.new(:file, :reasons) do
    def additive? = reasons.empty?
  end

  module_function

  def classify_file(path)
    classify_source(File.read(path), path)
  rescue SystemCallError => e
    Result.new(path, ["cannot read the file (#{e.class})"])
  end

  def classify_source(source, file = "(source)")
    Judge.new(source, file).result
  end

  class Judge
    attr_reader :result

    def initialize(source, file)
      @reasons = []
      @constants = {}
      @new_tables = {}
      @added_columns = Hash.new { |h, k| h[k] = [] }
      parsed = Prism.parse(source)
      if parsed.failure?
        @reasons << "Ruby parse error: #{parsed.errors.first&.message}"
      else
        program(parsed.value)
      end
      @result = Result.new(file, @reasons.uniq)
    end

    private

    def flag(node, why)
      @reasons << "line #{node.location.start_line}: #{why}"
    end

    def program(node)
      migrations = 0
      node.statements.body.each do |statement|
        if statement.is_a?(Prism::ClassNode) && migration_class?(statement)
          migrations += 1
          class_body(statement)
        else
          flag(statement, "code outside the migration class (#{describe(statement)})")
        end
      end
      @reasons << "no ActiveRecord::Migration class found" if migrations.zero?
    end

    def migration_class?(node)
      node.superclass&.slice.to_s.start_with?("ActiveRecord::Migration")
    end

    def class_body(node)
      statements = body_of(node.body)
      # Constants first, so a check constraint may name one defined further down.
      statements.grep(Prism::ConstantWriteNode).each { |c| constant(c) }
      runs = statements.grep(Prism::DefNode).select { |d| d.receiver.nil? && %i[change up].include?(d.name) }
      flag(node, "no change or up method") if runs.empty?
      statements.each do |statement|
        case statement
        when Prism::ConstantWriteNode then nil
        when Prism::DefNode
          # A helper could shadow an allowlisted method (def add_index ... execute ...): never trusted.
          next if statement.receiver.nil? && %i[change up down].include?(statement.name)
          flag(statement, "defines method #{statement.name} (helpers are not judged; review)")
        when Prism::CallNode
          next if statement.receiver.nil? && %i[disable_ddl_transaction! private].include?(statement.name)
          flag(statement, "class-level statement #{describe(statement)}")
        else flag(statement, "class-level statement #{describe(statement)}")
        end
      end
      runs.each { |d| statements_of(d.body) }
    end

    def constant(node)
      value = literal(node.value)
      if value.nil? && !literal_structure?(node.value)
        flag(node, "constant #{node.name} is computed (#{describe(node.value)})")
      end
      @constants[node.name] = value
    end

    def literal_structure?(node)
      case node
      when Prism::StringNode, Prism::SymbolNode, Prism::IntegerNode, Prism::FloatNode, Prism::TrueNode,
           Prism::FalseNode, Prism::NilNode, Prism::ConstantReadNode then true
      when Prism::ArrayNode then node.elements.all? { |e| literal_structure?(e) }
      when Prism::HashNode, Prism::KeywordHashNode
        node.elements.all? { |e| e.is_a?(Prism::AssocNode) && literal_structure?(e.key) && literal_structure?(e.value) }
      when Prism::InterpolatedStringNode
        node.parts.all? { |p| p.is_a?(Prism::StringNode) || (p.is_a?(Prism::EmbeddedStatementsNode) && body_of(p.statements).all? { |s| literal_structure?(s) }) }
      when Prism::CallNode
        %i[freeze join].include?(node.name) && node.receiver && literal_structure?(node.receiver) && node.block.nil?
      else false
      end
    end

    # The string value of a literal, constant or frozen literal, or nil.
    def literal(node)
      case node
      when Prism::StringNode then node.unescaped
      when Prism::SymbolNode then node.unescaped
      when Prism::ConstantReadNode then @constants[node.name]
      when Prism::InterpolatedStringNode
        parts = node.parts.map do |p|
          case p
          when Prism::StringNode then p.unescaped
          when Prism::EmbeddedStatementsNode
            inner = body_of(p.statements)
            (inner.size == 1) ? literal(inner.first) : nil
          end
        end
        parts.all? ? parts.join : nil
      when Prism::CallNode
        (node.name == :freeze && node.receiver) ? literal(node.receiver) : nil
      end
    end

    def body_of(node)
      case node
      when nil then []
      when Prism::StatementsNode then node.body
      when Prism::BeginNode
        flag(node, "begin/rescue block") if node.rescue_clause || node.ensure_clause
        body_of(node.statements)
      else [node]
      end
    end

    def statements_of(node)
      body_of(node).each { |s| statement(s) }
    end

    def statement(node)
      case node
      when Prism::CallNode then call(node)
      when Prism::IfNode
        guard(node.predicate)
        guarded { statements_of(node.statements) }
        branch = node.subsequent
        guarded { statements_of(branch.is_a?(Prism::ElseNode) ? branch.statements : branch) } if branch
      when Prism::UnlessNode
        guard(node.predicate)
        guarded { statements_of(node.statements) }
        guarded { statements_of(node.else_clause.statements) } if node.else_clause
      when Prism::ParenthesesNode then statements_of(node.body)
      else flag(node, "unrecognized statement #{describe(node)}")
      end
    end

    # Tables and columns created under an *_exists? guard are new only inside that branch: when the guard
    # skips them they may already exist with rows, so later statements treat them as existing (VL2-3).
    def guarded
      tables = @new_tables.dup
      columns = @added_columns.transform_values(&:dup)
      yield
    ensure
      @new_tables = tables
      @added_columns = Hash.new { |h, k| h[k] = [] }.merge!(columns)
    end

    def guard(node)
      ok = case node
      when Prism::CallNode
        if node.name == :!
          return guard(node.receiver)
        end
        EXISTS_PREDICATES.include?(node.name) &&
          (node.receiver.nil? || node.receiver.slice == "connection")
      when Prism::AndNode, Prism::OrNode then guard(node.left) && guard(node.right)
      when Prism::ParenthesesNode then body_of(node.body).all? { |s| guard(s) }
      else false
      end
      flag(node, "condition is not a schema existence check (#{describe(node)})") unless ok
      ok
    end

    def call(node)
      unless node.receiver.nil?
        flag(node, "unrecognized call #{describe(node)} (data change or code with side effects)")
        return
      end
      name = node.name
      args, opts = arguments(node)
      if DESTRUCTIVE.key?(name)
        flag(node, "#{name} #{DESTRUCTIVE[name]}")
        return
      end
      case name
      when :create_table then create_table(node, args, opts)
      when :create_join_table then create_join_table(node, args, opts)
      when :change_table then change_table(node, args, opts)
      when :add_column then add_column(node, table(args[0]), args[1], args[2], opts)
      when :add_reference, :add_belongs_to then add_reference(node, table(args[0]), args[1], opts)
      when :add_timestamps then add_timestamps(node, table(args[0]), opts)
      when :add_index then add_index(node, table(args[0]), args[1], opts)
      when :add_check_constraint then add_check_constraint(node, table(args[0]), args[1])
      when :add_foreign_key then add_foreign_key(node, table(args[0]), args[1], opts)
      when :create_enum, :add_enum_value, :change_column_comment, :change_table_comment, :say then nil
      when :say_with_time, :up_only then block_statements(node)
      when :reversible then reversible(node)
      else flag(node, "unrecognized statement #{describe(node)}")
      end
    end

    # Positional arguments and the trailing keyword hash (symbol keys => nodes).
    def arguments(node)
      list = node.arguments&.arguments || []
      opts = {}
      if list.last.is_a?(Prism::KeywordHashNode)
        list.last.elements.each do |e|
          if e.is_a?(Prism::AssocNode) && e.key.is_a?(Prism::SymbolNode)
            opts[e.key.unescaped.to_sym] = e.value
          else
            opts[:__unknown__] = e
          end
        end
        list = list[0...-1]
      end
      # Options the classifier cannot read statically (`**opts`, `**{force: :cascade}`, a braced trailing hash,
      # `*args`, `&block`) could hide force:, null: false, unique: true and the like: fail closed.
      if opts.key?(:__unknown__) || list.last.is_a?(Prism::HashNode) ||
         list.any? { |a| a.is_a?(Prism::SplatNode) || a.is_a?(Prism::BlockArgumentNode) } ||
         node.block.is_a?(Prism::BlockArgumentNode)
        flag(node, "options not statically known in #{describe(node)}")
      end
      [list, opts]
    end

    def table(node) = literal(node)

    def truthy?(node) = node && !node.is_a?(Prism::FalseNode) && !node.is_a?(Prism::NilNode)
    def false_node?(node) = node.is_a?(Prism::FalseNode)

    def new_table?(name) = name && @new_tables.key?(name)

    # if_not_exists: absent or the literal false means the object is created here; anything else may leave
    # an existing one (with its rows) in place.
    def may_exist?(opts) = opts.key?(:if_not_exists) && !false_node?(opts[:if_not_exists])

    # A default Rails writes as a constant: a non-nil literal, or an array/hash of literals.
    def static_default?(node)
      case node
      when Prism::StringNode, Prism::SymbolNode, Prism::IntegerNode, Prism::FloatNode, Prism::RationalNode,
           Prism::TrueNode, Prism::FalseNode then true
      when Prism::ArrayNode then node.elements.all? { |e| static_default?(e) || e.is_a?(Prism::NilNode) }
      when Prism::HashNode
        node.elements.all? { |e| e.is_a?(Prism::AssocNode) && static_default?(e.key) && (static_default?(e.value) || e.value.is_a?(Prism::NilNode)) }
      else false
      end
    end

    # The null: option on a column added to an existing table. Only the literal true (or no option) is
    # nullable; the literal false needs a literal non-nil default, or existing rows fail the constraint.
    # Anything else ((false), !true, a constant, nil, an expression) is not understood: review.
    def null_option(node, what, opts, implicit_not_null: false)
      if !opts.key?(:null)
        return unless implicit_not_null
        return if static_default?(opts[:default])
        flag(node, "#{what} is NOT NULL by default without a literal default on an existing table (pass null: true)")
      elsif opts[:null].is_a?(Prism::TrueNode)
        nil
      elsif false_node?(opts[:null])
        return if static_default?(opts[:default])
        detail = opts.key?(:default) ? "a non-literal or nil default (#{describe(opts[:default])})" : "a default"
        flag(node, "adds NOT NULL #{what} without #{detail} to an existing table (fails on existing rows)")
      else
        flag(node, "#{what} has null: #{describe(opts[:null])}, not the literal true or false (review)")
      end
    end

    def block_body(node)
      block = node.block
      return nil if block.nil?
      unless block.is_a?(Prism::BlockNode)
        flag(node, "#{node.name} takes a block argument (#{block.slice})")
        return nil
      end
      block
    end

    def block_statements(node)
      block = block_body(node)
      statements_of(block.body) if block
    end

    def block_param(block)
      params = block.parameters&.parameters
      req = params&.requireds&.first
      req.respond_to?(:name) ? req.name : nil
    end

    def create_table(node, args, opts)
      name = table(args[0])
      flag(node, "create_table with an unresolvable table name") unless name
      flag(node, "create_table force: drops an existing table") if truthy?(opts[:force])
      flag(node, "create_table as: copies data") if opts.key?(:as)
      # if_not_exists may leave an existing table in place: later statements treat it as existing.
      @new_tables[name] = true if name && !truthy?(opts[:if_not_exists])
      new_table_block(node, name)
    end

    def create_join_table(node, args, opts)
      flag(node, "create_join_table force: drops an existing table") if truthy?(opts[:force])
      names = args.first(2).map { |a| literal(a) }
      name = if opts[:table_name]
        literal(opts[:table_name])
      elsif names.size == 2 && names.all?
        # Same shared-prefix rule as ActiveRecord::ModelSchema.derive_join_table_name.
        names.sort.join("\0").gsub(/^(.*[_.])(.+)\0\1(.+)/, '\1\2_\3').tr("\0", "_")
      end
      flag(node, "create_join_table with an unresolvable table name") unless name
      @new_tables[name] = true if name && !may_exist?(opts)
      new_table_block(node, nil)
    end

    def new_table_block(node, _name)
      block = block_body(node)
      return unless block
      var = block_param(block)
      body_of(block.body).each do |s|
        if s.is_a?(Prism::CallNode) && s.receiver&.slice == var.to_s && var &&
            (COLUMN_TYPES.include?(s.name) || NEW_TABLE_EXTRAS.include?(s.name))
          _, o = arguments(s)
          flag(s, "a column with as: copies data") if o.key?(:as) && s.name != :virtual
          next
        end
        flag(s, "unrecognized statement in a create_table block #{describe(s)}")
      end
    end

    def change_table(node, args, _opts)
      name = table(args[0])
      block = block_body(node)
      return unless block
      var = block_param(block)
      body_of(block.body).each do |s|
        unless s.is_a?(Prism::CallNode) && var && s.receiver&.slice == var.to_s
          flag(s, "unrecognized statement in a change_table block #{describe(s)}")
          next
        end
        a, o = arguments(s)
        if TABLE_CHANGE_DESTRUCTIVE.key?(s.name)
          flag(s, "change_table #{s.receiver.slice}.#{s.name} #{TABLE_CHANGE_DESTRUCTIVE[s.name]}")
        elsif s.name == :column
          add_column(s, name, a[0], a[1], o)
        elsif COLUMN_TYPES.include?(s.name)
          a.each { |col| add_column(s, name, col, Prism::SymbolNode, o, type_name: s.name) }
        elsif %i[references belongs_to].include?(s.name)
          a.each { |ref| add_reference(s, name, ref, o) }
        elsif s.name == :timestamps then add_timestamps(s, name, o)
        elsif s.name == :index then add_index(s, name, a[0], o)
        elsif s.name == :check_constraint then add_check_constraint(s, name, a[0])
        elsif s.name == :foreign_key then add_foreign_key(s, name, a[0], o)
        else flag(s, "unrecognized change_table operation #{s.receiver.slice}.#{s.name}")
        end
      end
    end

    def add_column(node, table_name, column, type, opts, type_name: nil)
      col = literal(column)
      type_name ||= type.is_a?(Prism::SymbolNode) ? type.unescaped.to_sym : literal(type)&.to_sym
      unless table_name && col
        flag(node, "add_column with an unresolvable table or column name")
        return
      end
      @added_columns[table_name] << col unless may_exist?(opts)
      return if new_table?(table_name)
      null_option(node, "column #{table_name}.#{col}", opts)
      if type_name.nil?
        flag(node, "add_column #{table_name}.#{col} with an unresolvable type")
      elsif %i[primary_key serial bigserial].include?(type_name)
        flag(node, "adds a #{type_name} column #{table_name}.#{col} to an existing table (fills every existing row)")
      end
      if opts[:default].is_a?(Prism::LambdaNode) || (opts[:default].is_a?(Prism::CallNode) && %i[lambda proc].include?(opts[:default].name))
        flag(node, "adds #{table_name}.#{col} with a computed default (rewrites every existing row)")
      end
      if type_name == :virtual && truthy?(opts[:stored])
        flag(node, "adds a stored generated column #{table_name}.#{col} (rewrites the table)")
      end
      if truthy?(opts[:primary_key])
        flag(node, "adds a primary key column #{table_name}.#{col} to an existing table")
      end
      if opts.key?(:as) && type_name != :virtual
        flag(node, "add_column as: on an existing table")
      end
    end

    def add_reference(node, table_name, ref, opts)
      name = literal(ref)
      unless table_name && name
        flag(node, "add_reference with an unresolvable table or reference name")
        return
      end
      cols = ["#{name}_id"]
      cols << "#{name}_type" if truthy?(opts[:polymorphic])
      @added_columns[table_name].concat(cols) unless may_exist?(opts)
      return if new_table?(table_name)
      null_option(node, "reference #{table_name}.#{name}_id", opts)
      # A unique index on a column that did not exist before holds only NULLs: allowed. With if_not_exists:
      # the column may already hold rows, so any index option other than a literal true/false needs review.
      if may_exist?(opts) && opts.key?(:index) && !opts[:index].is_a?(Prism::TrueNode) && !false_node?(opts[:index])
        flag(node, "add_reference if_not_exists: with index options on #{table_name}.#{name}_id (the column may already hold rows)")
      end
    end

    def add_timestamps(node, table_name, opts)
      unless table_name
        flag(node, "add_timestamps with an unresolvable table name")
        return
      end
      @added_columns[table_name].concat(%w[created_at updated_at]) unless may_exist?(opts)
      return if new_table?(table_name)
      # Rails defaults timestamps to NOT NULL: on an existing table that fails without a default.
      null_option(node, "add_timestamps on an existing table", opts, implicit_not_null: true)
    end

    def index_columns(columns)
      case columns
      when Prism::ArrayNode then columns.elements.map { |e| literal(e) }
      when Prism::SymbolNode then [columns.unescaped]
      when Prism::StringNode
        # A plain column name, or an expression (lower(email), COALESCE(...)): only names are recognized.
        columns.unescaped.match?(/\A[a-z_][a-z0-9_]*\z/i) ? [columns.unescaped] : [nil]
      else [nil]
      end
    end

    def added_in_this_migration?(table_name, columns)
      return false unless table_name
      columns.any? && columns.all? { |c| c && @added_columns[table_name].include?(c) }
    end

    def add_index(node, table_name, columns, opts)
      flag(node, "add_index with an unresolvable table name") unless table_name
      return if new_table?(table_name)
      unique = truthy?(opts[:unique])
      if unique && !added_in_this_migration?(table_name, index_columns(columns))
        why = opts.key?(:where) ? "a unique partial index" : "a unique index"
        flag(node, "adds #{why} on existing columns of #{table_name} (fails on duplicate rows and rejects writes older code makes)")
      end
    end

    def add_check_constraint(node, table_name, expression)
      return if new_table?(table_name)
      sql = literal(expression)
      if sql.nil?
        flag(node, "add_check_constraint with an unresolvable expression on #{table_name || "a table"}")
        return
      end
      columns = sql_identifiers(sql)
      return if added_in_this_migration?(table_name, columns)
      flag(node, "adds a check constraint to existing columns of #{table_name || "a table"} (#{(columns - @added_columns[table_name]).first(4).join(", ")}): validates existing rows and rejects writes older code makes")
    end

    def add_foreign_key(node, table_name, to_table, opts)
      return if new_table?(table_name)
      column = opts[:column] ? literal(opts[:column]) : (literal(to_table)&.then { |t| "#{t.sub(/s\z/, "")}_id" })
      return if added_in_this_migration?(table_name, [column])
      flag(node, "adds a foreign key on existing column #{table_name}.#{column} (validates existing rows; restricts deletes older code makes)")
    end

    def reversible(node)
      block = block_body(node)
      return unless block
      var = block_param(block)
      body_of(block.body).each do |s|
        if s.is_a?(Prism::CallNode) && var && s.receiver&.slice == var.to_s && %i[up down].include?(s.name)
          block_statements(s) if s.name == :up # dir.down runs only on rollback
        else
          flag(s, "unrecognized statement in a reversible block #{describe(s)}")
        end
      end
    end

    # Column-like identifiers in a check expression: string literals, casts and known SQL words removed.
    def sql_identifiers(sql)
      text = sql.gsub(/'(?:[^']|'')*'/, " ").gsub(/::\s*[a-z_]+(?:\s+varying)?(?:\[\])?/i, " ")
      text = text.gsub(/"([a-z_][a-z0-9_]*)"/i, ' \1 ')
      text.scan(/\b[a-z_][a-z0-9_]*\b/i).map(&:downcase).reject { |w| SQL_WORDS.include?(w) }.uniq
    end

    def describe(node)
      text = node.slice.lines.first.to_s.strip
      (text.length > 70) ? "#{text[0, 67]}..." : text
    end
  end
end

if $PROGRAM_NAME == __FILE__
  json = ARGV.delete("--json")
  if ARGV.empty?
    warn "usage: ruby ops/migration_safety.rb [--json] FILE..."
    exit 2
  end
  results = ARGV.map { |f| MigrationSafety.classify_file(f) }
  if json
    puts JSON.pretty_generate(results.map { |r| {file: r.file, additive: r.additive?, reasons: r.reasons} })
  else
    results.each do |r|
      puts r.additive? ? "#{r.file}: additive" : "#{r.file}: review: #{r.reasons.join("; ")}"
    end
  end
  exit(results.all?(&:additive?) ? 0 : 1)
end
