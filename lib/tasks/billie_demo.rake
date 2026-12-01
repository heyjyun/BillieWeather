# Deletes Explore Demo accounts older than Finance::DemoAccount::LIFETIME, with all their data. Safe to run on a
# schedule (Cloud Scheduler / cron) in any environment: it only ever selects addresses on the reserved demo domain.
namespace :billie do
  namespace :demo do
    desc "Delete expired Explore Demo accounts and their synthetic data"
    task cleanup: :environment do
      puts "Deleted #{Finance::DemoAccount.cleanup!} expired demo account(s)."
    end
  end
end
