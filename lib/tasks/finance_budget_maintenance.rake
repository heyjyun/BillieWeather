namespace :finance do
  desc "Budget maintenance: automatic lifecycle transitions, period close and notifications for every person (idempotent)"
  task budget_maintenance: :environment do
    puts JSON.generate(Finance::BudgetMaintenanceJob.perform_now)
  rescue => error
    abort error.message
  end
end
