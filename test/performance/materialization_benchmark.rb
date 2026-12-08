require "test_helper"
require "json"
require_relative "support/synthetic_ledger"
require_relative "support/probe"

# Benchmark of the materialization engine on a synthetic ledger. Not part of the ordinary suite (the file
# name does not end in _test.rb); run it on purpose:
#
#   PERF_LEVEL=L3 PERF_RUNS=5 bin/rails test test/performance/materialization_benchmark.rb
#
# Every reader is measured with the engine off (live) and on, and the two results are compared for
# equality. Engine operations (first build, refresh after one entry and after a 1,000-row bulk insert,
# verification), storage and the cost the triggers add to writes are measured too. Results are written to
# tmp/perf/materialization-<level>.json. Everything runs inside the test transaction.
class MaterializationBenchmark < ActiveSupport::TestCase
  M = Finance::Materialization

  def timed
    started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
    value = yield
    [((Process.clock_gettime(Process::CLOCK_MONOTONIC) - started) * 1000).round(1), value]
  end

  def measure(runs)
    results = nil
    samples = (0..runs).map do
      ActiveRecord::Base.connection.clear_query_cache
      BilliePerf::Probe.measure do
        results = yield
        [200, 0]
      end
    end.drop(1)
    [{queries: samples.last.queries, db_ms: BilliePerf::Probe.percentile(samples.map(&:db_ms), 50).round(1),
      wall_p50: BilliePerf::Probe.percentile(samples.map(&:wall_ms), 50).round(1), allocations: samples.last.allocations}, results]
  end

  def bulk_insert(user, account_id, rows, day)
    ActiveRecord::Base.connection.execute(<<~SQL.squish)
      INSERT INTO finance_transactions (user_id, bank_account_id, booked_on, description, original_description, amount, kind, category, entry_origin, bank_posting_status, created_at, updated_at)
      SELECT #{Integer(user.id)}, #{Integer(account_id)}, date '#{day}' - (g % 20), 'Bench ' || g, 'Bench ' || g, -(1 + g % 90), 'expense', 'Groceries', 'manual', 'posted', now(), now()
      FROM generate_series(1, #{Integer(rows)}) g
    SQL
  end

  test "materialization engine on a synthetic ledger" do
    skip "the change signal is not installed" unless M.signal?
    level = ENV.fetch("PERF_LEVEL", "L1")
    runs = Integer(ENV.fetch("PERF_RUNS", "5"))
    transactions, accounts = BilliePerf::SyntheticLedger.level(level)
    connection = ActiveRecord::Base.connection
    user = create(:user)
    generation, = timed { BilliePerf::SyntheticLedger.new(user: user, transactions: transactions, accounts: accounts).generate! }
    profile = Finance::Profile.find_by!(user_id: user.id)
    today = user.finance_today
    first_account = Finance::BankAccount.where(user_id: user.id).order(:sort_order).first

    readers = {
      "account_facts" => -> { Finance::AccountFacts.new(user: user, today: today, profile_currency: profile.currency).groups.transform_values { |rows| Finance::AccountFacts.comparable(rows) } },
      "snapshot_all_time" => -> { Finance::Snapshot.new(user: user).to_h },
      "snapshot_one_year" => -> { Finance::Snapshot.new(user: user, start_date: today - 365, end_date: today).to_h },
      "spending_mix" => -> { Finance::SpendingBreakdown.new(user: user).mix },
      "spending_monthly" => -> { Finance::SpendingBreakdown.new(user: user).monthly(months: 12) },
      "flows_usd_only_by_category" => lambda {
        values = Finance::Fx::LedgerValues.new(currency: "USD")
        usd = Finance::BankAccount.where(user_id: user.id, currency: "USD").order(:id).first
        Finance::Flows.new(values: values).grouped(Finance::Flows::Scope.new(user_id: user.id, account_id: usd.id, kinds: Finance::Domain::EXPENSE_KINDS), :category)
      }
    }

    report = {level: level, transactions: transactions, accounts: accounts, runs: runs, generated_in_s: (generation / 1000).round(1),
              commit: `git rev-parse --short HEAD 2>/dev/null`.strip, engine: {}, readers: {}, writes: {}}

    live = {}
    M.with_mode("off") do
      readers.each do |name, reader|
        stats, live[name] = measure(runs, &reader)
        report[:readers][name] = {live: stats}
      end
    end

    engine = report[:engine]
    engine[:log_rows_after_generation] = connection.select_value("SELECT COUNT(*) FROM finance_change_log WHERE user_id = #{user.id}")
    engine[:build_ms], status = timed { M.refresh(user.id) }
    engine[:build_status] = status.to_s
    engine[:account_fact_rows] = M::AccountFact.where(user_id: user.id).count
    engine[:flow_fact_rows] = M::FlowFact.where(user_id: user.id).count
    connection.execute("ANALYZE finance_account_period_facts, finance_flow_period_facts, finance_change_log")
    %w[finance_account_period_facts finance_flow_period_facts finance_transactions].each do |table|
      engine[:"#{table}_bytes"] = connection.select_value("SELECT pg_total_relation_size('#{table}')")
    end

    M.with_mode("on") do
      readers.each do |name, reader|
        stats, served = measure(runs, &reader)
        report[:readers][name][:on] = stats
        report[:readers][name][:equal] = served == live[name]
      end
    end

    # Incremental maintenance.
    ledger = Finance::Ledger.new(user)
    writes = report[:writes]
    create = ->(i) { ledger.create({kind: "expense", amount: "12.34", booked_on: (today - 3 - i).iso8601, account_id: first_account.id, category: "Groceries"}, actor: "user", origin: "manual") }
    create.call(0) # warm-up
    writes[:ledger_create_with_signal_p50_ms] = BilliePerf::Probe.percentile((1..20).map { |i| timed { create.call(i) }.first }, 50)
    begin
      connection.execute("SET session_replication_role = replica")
      writes[:ledger_create_without_signal_p50_ms] = BilliePerf::Probe.percentile((21..40).map { |i| timed { create.call(i) }.first }, 50)
    rescue ActiveRecord::StatementInvalid
      writes[:ledger_create_without_signal_p50_ms] = nil
    ensure
      connection.execute("SET session_replication_role = origin")
    end
    M.refresh(user.id, force: true) # the entries written without the signal are not in the facts
    writes[:one_entry_ms], = timed { create.call(41) }
    engine[:refresh_one_entry_ms], = timed { M.refresh(user.id) }
    M.with_mode("on") do
      stats, = measure(1) { Finance::AccountFacts.new(user: user, today: today, profile_currency: profile.currency).groups }
      engine[:account_facts_after_write] = stats
    end
    writes[:bulk_1000_with_signal_ms], = timed { bulk_insert(user, first_account.id, 1000, today) }
    engine[:log_rows_for_bulk_1000] = connection.select_value("SELECT COUNT(*) FROM finance_change_log WHERE user_id = #{user.id}")
    engine[:refresh_bulk_1000_ms], = timed { M.refresh(user.id) }
    begin
      connection.execute("SET session_replication_role = replica")
      writes[:bulk_1000_without_signal_ms], = timed { bulk_insert(user, first_account.id, 1000, today - 40) }
    rescue ActiveRecord::StatementInvalid
      writes[:bulk_1000_without_signal_ms] = nil # the role may not set session_replication_role
    ensure
      connection.execute("SET session_replication_role = origin")
    end
    # The rows written without the signal are exactly the fault verification exists for.
    engine[:verify_with_repair_ms], result = timed { M.verify(user.id) }
    engine[:verify_status_after_unrecorded_write] = result.status
    engine[:verify_clean_ms], result = timed { M.verify(user.id) }
    engine[:verify_clean_status] = result.status
    engine[:rebuild_ms], = timed { M.refresh(user.id, force: true) }

    directory = Rails.root.join("tmp/perf")
    FileUtils.mkdir_p(directory)
    File.write(directory.join("materialization-#{level}.json"), JSON.pretty_generate(report))

    puts "\nmaterialization #{level}: #{transactions} entries, #{accounts} accounts (generated in #{report[:generated_in_s]} s), #{runs} warm runs"
    puts "reader                        mode  queries    db_ms  wall_p50      alloc  equal"
    report[:readers].each do |name, r|
      puts format("%-28s  live %8d %8.1f %9.1f %10d", name, *r[:live].values_at(:queries, :db_ms, :wall_p50, :allocations))
      puts format("%-28s  on   %8d %8.1f %9.1f %10d  %s", "", *r[:on].values_at(:queries, :db_ms, :wall_p50, :allocations), r[:equal])
    end
    engine.each { |key, value| puts format("engine %-40s %s", key, value) }
    writes.each { |key, value| puts format("write  %-40s %s", key, value) }
    assert report[:readers].values.all? { |r| r[:equal] }, "a materialized reader differed from live: #{report[:readers].reject { |_, r| r[:equal] }.keys.join(", ")}"
    assert_equal "ok", engine[:verify_clean_status]
  end
end
