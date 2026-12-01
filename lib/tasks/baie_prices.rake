# Per-token price rows for the BAIE managed layers (micro-USD per million tokens), from Google's published
# Standard paid-tier prices at aistudio.google.com/docs/pricing, read 2026-11-30:
#   gemini-decision-1        $0.10 input, output not applicable (0 output tokens)
#   gemini-3.1-flash-lite    $0.25 input (text/image/video), $1.50 output
#   gemini-3.6-flash / 3.8   $0.75 / $3.75 through 2026-12-31, then $1.50 / $7.50 from 2027-01-01
#   gemini-3.1-pro-preview   $2.00 / $12.00 for prompts <= 200k tokens, $4.00 / $18.00 above
# A row holds one price, so the flash and pro rows use the higher figure: admission overestimates rather than
# undercharging a budget. Writing prices never enables a layer; each stays off until its own ENABLED switch.
module BaiePrices
  ROWS = [
    ["gemini_decisions", "gemini-decision-1", 100_000, 0],
    ["gemini", "gemini-3.1-flash-lite", 250_000, 1_500_000],
    ["gemini", "gemini-3.6-flash", 1_500_000, 7_500_000],
    ["gemini", "gemini-3.8-flash", 1_500_000, 7_500_000],
    ["gemini", "gemini-3.1-pro-preview", 4_000_000, 18_000_000]
  ].freeze

  module_function

  # Idempotent: returns [provider, model, "created" | "updated" | "unchanged"] per row.
  def apply!
    Ai::ModelPrice.transaction do
      ROWS.map do |provider, model, input, output|
        price = Ai::ModelPrice.find_or_initialize_by(provider: provider, model: model)
        state = price.new_record? ? "created" : "updated"
        price.assign_attributes(input_micros_per_mtok: input, output_micros_per_mtok: output, managed: true, active: true,
          billing_unit: nil, micros_per_unit: nil)
        state = "unchanged" unless price.changed?
        price.save!
        [provider, model, state]
      end
    end
  end
end

namespace :ai do
  desc "Upsert BAIE per-token model prices in the pinned Development database only (DRY_RUN=1 lists them)"
  task development_baie_prices: :environment do
    if ENV["DRY_RUN"] == "1"
      BaiePrices::ROWS.each { |row| puts row.join("\t") }
      next
    end
    abort "Development target required" unless Rails.env.development? && ENV["BILLIE_DB_ENV"] == "development"
    ActiveRecord::Base.connection_pool.with_connection do |db|
      BillieDatabaseTarget.verify_development_connection!(db.raw_connection)
      BaiePrices.apply!.each { |row| puts row.join("\t") }
    end
  end
end
