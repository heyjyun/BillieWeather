namespace :finance do
  namespace :forecast_snapshots do
    desc "Report forecast snapshots past retention (Finance::ForecastSnapshotRetention); APPLY=1 deletes them"
    task prune: :environment do
      options = {apply: ENV["APPLY"] == "1"}
      options[:keep_days] = Integer(ENV["KEEP_DAYS"]) if ENV["KEEP_DAYS"].present?
      options[:limit] = Integer(ENV["LIMIT"]) if ENV["LIMIT"].present?
      raise ArgumentError, "KEEP_DAYS must be at least 120" if options[:keep_days] && options[:keep_days] < 120
      puts JSON.generate(Finance::ForecastSnapshotRetention.run(**options).merge(applied: options[:apply]))
    end
  end
end
