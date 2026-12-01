# Internal BillieWeather AI usage and cost report (Ai::UsageReport), for administrators and operators only.
# Prints JSON with no prompt or answer text: totals, by day, model, feature (task), person (user id, email, team),
# failures by code, and the open-access window (Ai::AccessPolicy).
#
#   bin/rails ai:usage:report               # last 30 days, this deployment's environment
#   bin/rails ai:usage:report DAYS=7 USER_ID=42
namespace :ai do
  namespace :usage do
    desc "Print the internal BillieWeather AI usage and cost report as JSON"
    task report: :environment do
      days = Integer(ENV.fetch("DAYS", "30"))
      report = Ai::UsageReport.new(since: days.days.ago, environment: Ai::LayerConfig.environment).as_json
      if (user_id = ENV["USER_ID"].presence)
        report[:by_user] = report[:by_user].select { |row| row[:user_id] == user_id.to_i }
      end
      puts JSON.pretty_generate(report)
    end
  end
end
