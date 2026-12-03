namespace :finance do
  desc "Reconcile cash-flow forecast snapshots against actual results (docs/architecture/cash-flow-forecast-2.md)"
  task forecast_outcomes_sweep: :environment do
    reconciled = Finance::ForecastReconciliation.run
    puts JSON.generate(snapshots_reconciled: reconciled)
  end
end
