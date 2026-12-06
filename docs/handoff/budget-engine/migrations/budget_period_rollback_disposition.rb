# Data disposition before rolling back RelaxBudgetPeriodAndScopeConstraints (20261205100000).
#
# The relaxation lets finance_budgets hold rows the original rules reject: a period other than month/year, and
# more than one budget per legacy scope (user, period, category, project). Its `down` refuses while such rows
# exist. This script is the reviewed way to clear them without losing them:
#
#   bin/rails runner <this file> plan                    list what would be archived; changes nothing
#   bin/rails runner <this file> archive OUT.json        archive + delete in ONE transaction (see below)
#   bin/rails runner <this file> restore [BATCH|IN.json] after the relaxation is re-applied, put them back
#
# archive: locks finance_budgets against writes, copies every offending budget (to_jsonb, every column) and
# every row that depends on it (allocations, goals, notifications, periods, revisions; the parent link of any
# other budget that points at it) into the side table budget_period_rollback_archive under one batch id,
# writes the same rows to OUT.json (with counts and a SHA-256 of the row payload), and only then deletes the
# offending budgets (their children go with them through the existing ON DELETE CASCADE). If the file cannot be
# written, or any offending row is still present after the delete, the transaction rolls back and nothing is
# removed. The side table is not part of schema.rb on purpose: drop it by hand once the batch is no longer
# needed (`DROP TABLE budget_period_rollback_archive`).
#
# restore: refuses unless the relaxed constraint and the partial legacy-scope index are in place, then
# re-inserts the batch with its original ids, children and parent links in one transaction. A parent link is
# re-attached only if that budget still has no parent (a change made since the archive wins). Any conflict
# (for example a new live budget now holding the same legacy scope) rolls the whole restore back.
#
# There is no in-place "convert" mode: none of the relaxed shapes has a month/year equivalent with the same
# meaning (a weekly, quarterly, custom-range, one-time or until-goal budget re-labelled month/year would count a
# different window), and a second budget in one scope cannot be merged into another without changing either.
# Archive + restore is lossless instead: every column of every affected row survives the round trip.
require "digest"
require "json"
require "securerandom"

module BudgetPeriodRollbackDisposition
  ARCHIVE = "budget_period_rollback_archive"
  CHILDREN = %w[finance_budget_allocations finance_budget_goals finance_budget_notifications finance_budget_periods finance_budget_revisions].freeze

  module_function

  def conn = ActiveRecord::Base.connection

  # The offending-row queries live in the migration itself, so `down` and this script can never disagree.
  def migration
    require Dir[Rails.root.join("db/migrate/*_relax_budget_period_and_scope_constraints.rb").to_s].sole unless defined?(::RelaxBudgetPeriodAndScopeConstraints)
    ::RelaxBudgetPeriodAndScopeConstraints
  end

  def offenders
    period = conn.select_values(migration::OFFENDING_PERIOD_SQL).map(&:to_i)
    scope = conn.select_values(migration::OFFENDING_SCOPE_SQL).map(&:to_i)
    {period: period.sort, scope: (scope - period).sort}
  end

  def rows(table, column, ids)
    return [] if ids.empty?
    conn.select_rows("SELECT row_to_json(t)::text FROM #{conn.quote_table_name(table)} t WHERE #{conn.quote_column_name(column)} IN (#{ids.join(",")}) ORDER BY id")
      .map { |(json)| JSON.parse(json) }
  end

  def plan
    found = offenders
    ids = found.values.flatten
    puts "offending budgets: #{ids.size} (period #{found[:period].size}, shared scope #{found[:scope].size})"
    rows("finance_budgets", "id", ids).each do |b|
      puts "  budget #{b["id"]} user=#{b["user_id"]} period=#{b["period"]} status=#{b["status"]} category=#{b["category"].inspect} project=#{b["project_id"].inspect} name=#{b["name"].inspect}"
    end
    CHILDREN.each { |t| puts "  #{t}: #{rows(t, "budget_id", ids).size}" }
    puts "  child budgets whose parent link would be detached: #{rows("finance_budgets", "parent_budget_id", ids).count { |r| !ids.include?(r["id"]) }}"
    ids
  end

  def archive(path)
    raise ArgumentError, "usage: archive OUT.json" if path.blank?
    raise ArgumentError, "#{path} already exists" if File.exist?(path)
    batch = SecureRandom.uuid
    archived = ActiveRecord::Base.transaction do
      conn.execute("LOCK TABLE finance_budgets IN SHARE ROW EXCLUSIVE MODE")
      ids = offenders.values.flatten
      next false if ids.empty?
      conn.execute(<<~SQL)
        CREATE TABLE IF NOT EXISTS #{ARCHIVE} (
          id bigserial PRIMARY KEY, batch uuid NOT NULL, archived_at timestamptz NOT NULL DEFAULT now(),
          table_name text NOT NULL, row_id bigint NOT NULL, kind text NOT NULL, payload jsonb NOT NULL)
      SQL
      list = ids.join(",")
      insert = ->(table, where, kind) do
        conn.execute("INSERT INTO #{ARCHIVE} (batch, table_name, row_id, kind, payload) " \
          "SELECT #{conn.quote(batch)}, #{conn.quote(table)}, t.id, #{conn.quote(kind)}, to_jsonb(t) FROM #{table} t WHERE #{where}")
      end
      insert.call("finance_budgets", "t.id IN (#{list})", "budget")
      CHILDREN.each { |table| insert.call(table, "t.budget_id IN (#{list})", "child") }
      insert.call("finance_budgets", "t.parent_budget_id IN (#{list}) AND t.id NOT IN (#{list})", "parent_link")

      payload = conn.select_rows("SELECT table_name, row_id, kind, payload::text FROM #{ARCHIVE} WHERE batch = #{conn.quote(batch)} ORDER BY id")
        .map { |table, id, kind, json| {"table" => table, "row_id" => id.to_i, "kind" => kind, "row" => JSON.parse(json)} }
      body = JSON.generate(payload)
      counts = payload.group_by { |r| "#{r["kind"]}:#{r["table"]}" }.transform_values(&:size)
      File.write(path, JSON.pretty_generate({"batch" => batch, "migration" => "20261205100000", "archived_at" => Time.now.utc.iso8601,
        "counts" => counts, "sha256" => Digest::SHA256.hexdigest(body), "rows" => payload}))
      File.open(path) { |f| f.fsync }

      conn.execute("DELETE FROM finance_budgets WHERE id IN (#{list})")
      left = offenders.values.flatten
      raise "offending rows remain after delete: #{left.inspect}" if left.any?
      puts "archived batch #{batch}: #{counts.inspect} -> #{path}; deleted #{ids.size} budgets"
      true
    end
    puts "nothing to archive" unless archived
    archived ? batch : nil
  end

  def relaxed?
    definition = conn.select_value("SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'finance_budgets_period' AND conrelid = 'finance_budgets'::regclass").to_s
    definition.include?("'weekly'") && conn.index_name_exists?(:finance_budgets, "index_finance_budgets_on_legacy_scope")
  end

  def restore(source = nil)
    raise "the relaxed constraints are not in place; run the migration's up first" unless relaxed?
    payload, batch =
      if source.to_s.end_with?(".json")
        doc = JSON.parse(File.read(source))
        raise "#{source}: sha256 mismatch" unless Digest::SHA256.hexdigest(JSON.generate(doc["rows"])) == doc["sha256"]
        [doc["rows"], doc["batch"]]
      else
        batch = source.presence || conn.select_value("SELECT batch FROM #{ARCHIVE} ORDER BY id DESC LIMIT 1")
        raise "no archived batch" unless batch
        [conn.select_rows("SELECT table_name, row_id, kind, payload::text FROM #{ARCHIVE} WHERE batch = #{conn.quote(batch)} ORDER BY id")
          .map { |table, id, kind, json| {"table" => table, "row_id" => id.to_i, "kind" => kind, "row" => JSON.parse(json)} }, batch]
      end
    by_kind = payload.group_by { |r| r["kind"] }
    put = ->(table, row) do
      conn.execute("INSERT INTO #{table} SELECT * FROM jsonb_populate_record(NULL::#{table}, #{conn.quote(JSON.generate(row))}::jsonb)")
    end
    ActiveRecord::Base.transaction do
      budgets = by_kind.fetch("budget", [])
      budgets.each { |r| put.call("finance_budgets", r["row"].merge("parent_budget_id" => nil)) }
      by_kind.fetch("child", []).each { |r| put.call(r["table"], r["row"]) }
      links = budgets + by_kind.fetch("parent_link", [])
      links.each do |r|
        parent = r["row"]["parent_budget_id"]
        next unless parent
        conn.execute("UPDATE finance_budgets SET parent_budget_id = #{Integer(parent)} WHERE id = #{Integer(r["row_id"])} AND parent_budget_id IS NULL")
      end
      puts "restored batch #{batch}: #{budgets.size} budgets, #{by_kind.fetch("child", []).size} child rows, #{links.count { |r| r["row"]["parent_budget_id"] }} parent links"
    end
  end
end

case (mode = ARGV.shift)
when "plan" then BudgetPeriodRollbackDisposition.plan
when "archive" then BudgetPeriodRollbackDisposition.archive(ARGV.shift)
when "restore" then BudgetPeriodRollbackDisposition.restore(ARGV.shift)
else abort "usage: bin/rails runner #{__FILE__} plan | archive OUT.json | restore [BATCH|IN.json] (got #{mode.inspect})"
end
