# Model prices come from Ai::PricingRegistry (the maintained, provider-specific price list). Every environment seeds
# them automatically on its first AI request and when Support Admin → BillieWeather AI opens; these tasks run the
# same sync by hand, for example right after a release.
module BaiePrices
  module_function

  def rows = Ai::PricingRegistry::ENTRIES.map { |e| [e.provider, e.model, e.input, e.output] }

  # Idempotent: returns [provider, model, "created" | "updated" | "unchanged"] per row, resetting rows to the registry.
  def apply! = Ai::PricingRegistry.sync!(overwrite: true)
end

namespace :ai do
  namespace :prices do
    desc "Seed model prices from Ai::PricingRegistry (keeps admin edits; FORCE=1 resets rows to the registry; DRY_RUN=1 lists them)"
    task sync: :environment do
      if ENV["DRY_RUN"] == "1"
        Ai::PricingRegistry::ENTRIES.each { |e| puts [e.provider, e.model, e.input, e.output].join("\t") }
        next
      end
      Ai::PricingRegistry.sync!(overwrite: ENV["FORCE"] == "1", extra: Ai::PricingRegistry.configured_models).each { |row| puts row.join("\t") }
    end
  end

  desc "Upsert BAIE per-token model prices in the pinned Development database only (DRY_RUN=1 lists them)"
  task development_baie_prices: :environment do
    if ENV["DRY_RUN"] == "1"
      BaiePrices.rows.each { |row| puts row.join("\t") }
      next
    end
    abort "Development target required" unless Rails.env.development? && ENV["BILLIE_DB_ENV"] == "development"
    ActiveRecord::Base.connection_pool.with_connection do |db|
      BillieDatabaseTarget.verify_development_connection!(db.raw_connection)
      BaiePrices.apply!.each { |row| puts row.join("\t") }
    end
  end
end
