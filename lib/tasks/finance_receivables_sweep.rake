namespace :finance do
  desc "Receivables Intelligence 2.0 daily sweep: persist prediction snapshots, suggest payment matches, and mark missed payment promises (docs/architecture/receivables-risk.md)"
  task receivables_sweep: :environment do
    next puts(JSON.generate(status: "disabled")) unless Finance::Receivables.enabled?
    # Snapshotter.sweep! and Reconciler.sweep! are idempotent (find_or_create): their counts are open
    # invoices/candidates touched today, not newly created rows, so a rerun reports honestly, not zero.
    snapshots = 0
    matches = 0
    missed_promises = 0
    User.find_each do |user|
      next unless Finance::ReceivableInvoice.for_user(user).exists?
      snapshots += Finance::Receivables::Snapshotter.sweep!(user).size
      matches += Finance::Receivables::Reconciler.sweep!(user).size
      missed_promises += Finance::ReceivableInvoice.sweep_missed_promises!(user)
    end
    puts JSON.generate(snapshots_touched: snapshots, match_candidates_touched: matches, promises_marked_missed: missed_promises)
  end
end
