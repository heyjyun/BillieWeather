# Financial materialization engine (Finance::Materialization, docs/campaigns/task-01/MIGRATION-AND-ROLLBACK.md).
namespace :finance do
  namespace :materialization do
    desc "Install or update the change-signal triggers (idempotent; needs a role that may create functions and triggers)"
    task install: :environment do
      puts "finance signal: #{BillieFinanceSignal.install!(ActiveRecord::Base.connection)} (#{BillieFinanceSignal.fingerprint})"
    end

    desc "Remove the change-signal triggers; every reader computes live afterwards"
    task uninstall: :environment do
      puts "finance signal: #{BillieFinanceSignal.uninstall!(ActiveRecord::Base.connection)}"
    end

    desc "Mode, signal, epoch, built owners, waiting changes and recent events"
    task status: :environment do
      m = Finance::Materialization
      c = ActiveRecord::Base.connection
      puts "mode: #{m.mode}"
      puts "signal installed: #{m.signal?} (expected #{BillieFinanceSignal.fingerprint})"
      puts "engine version: #{m.engine_version}"
      puts "epoch: #{m.current_epoch}"
      puts "owners built: #{m::State.count} (quarantined: #{m::State.where(verified_status: "quarantined").count})"
      puts "waiting changes: #{c.select_value("SELECT COUNT(*) FROM finance_change_log")} rows, #{c.select_value("SELECT COUNT(DISTINCT user_id) FROM finance_change_log")} owners"
      puts "fact rows: #{m::AccountFact.count} account, #{m::FlowFact.count} flow"
      m::Event.where(created_at: 7.days.ago..).group(:kind).count.sort.each { |kind, count| puts "events (7 days) #{kind}: #{count}" }
    end

    desc "Apply waiting changes for every owner that has any (LIMIT owners per run, default 500)"
    task refresh: :environment do
      m = Finance::Materialization
      abort "finance signal is not installed" unless m.signal?
      results = m.pending_user_ids(limit: ENV.fetch("LIMIT", 500)).map { |id| m.refresh(id) }.tally
      puts "refreshed: #{results.inspect}; orphan log rows removed: #{m.prune_orphans}"
    end

    desc "Check stored facts against the ledger and repair differences (USER_ID=n for one owner, REPAIR=0 to only report)"
    task verify: :environment do
      m = Finance::Materialization
      abort "finance signal is not installed" unless m.signal?
      ids = ENV["USER_ID"] ? [Integer(ENV["USER_ID"])] : m::State.order(Arel.sql("verified_at ASC NULLS FIRST")).limit(Integer(ENV.fetch("LIMIT", 500))).pluck(:user_id)
      results = ids.map { |id| m.verify(id, repair: ENV["REPAIR"] != "0").status }.tally
      puts "verified #{ids.size} owners: #{results.inspect}"
      exit 1 if results.keys.intersect?(%w[mismatch quarantined])
    end

    desc "Rebuild one owner's facts from the ledger and end a quarantine (USER_ID=n)"
    task rebuild: :environment do
      result = Finance::Materialization.release(Integer(ENV.fetch("USER_ID")))
      puts "rebuilt: #{result.status}"
    end
  end
end
