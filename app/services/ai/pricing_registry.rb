module Ai
  # The maintained, provider-specific price list for BillieWeather AI's managed models, in micro-USD per million
  # tokens (or per decision). It seeds Ai::ModelPrice automatically in every environment, so no administrator has
  # to type prices before AI can run, and it prices any model that has no stored row yet.
  #
  # Stored rows win: an administrator's edit in Support Admin → BillieWeather AI is never overwritten by a sync.
  # When the provider changes a price, update VERSION and the entries here; `bin/rails ai:prices:sync FORCE=1`
  # (or the admin "Sync" button with overwrite) applies the new figures to existing rows.
  #
  # Source: Google's published Standard paid-tier prices, aistudio.google.com/docs/pricing, read 2026-11-30.
  #   gemini-decision-1        $0.10 per million input tokens; no output tokens
  #   gemini-3.1-flash-lite    $0.25 input, $1.50 output
  #   gemini-3.6-flash / 3.8   $0.75 / $3.75 through 2026-12-31, then $1.50 / $7.50 from 2027-01-01
  #   gemini-3.1-pro-preview   $2.00 / $12.00 for prompts <= 200k tokens, $4.00 / $18.00 above
  # A row holds one price, so flash and pro use the higher figure: estimates overstate rather than understate spend.
  module PricingRegistry
    VERSION = "2026-11-30"

    Entry = Data.define(:provider, :model, :input, :output) do
      def attributes = {input_micros_per_mtok: input, output_micros_per_mtok: output, managed: true, active: true,
                        billing_unit: nil, micros_per_unit: nil}
    end

    ENTRIES = [
      Entry.new("gemini_decisions", "gemini-decision-1", 100_000, 0),
      Entry.new("gemini", "gemini-3.1-flash-lite", 250_000, 1_500_000),
      Entry.new("gemini", "gemini-3.6-flash", 1_500_000, 7_500_000),
      Entry.new("gemini", "gemini-3.8-flash", 1_500_000, 7_500_000),
      Entry.new("gemini", "gemini-3.1-pro-preview", 4_000_000, 18_000_000)
    ].freeze

    # Family prices for a provider model ID that is not listed above (a new Gemini release, or a deployment that
    # pins a model by secret). Most specific pattern first; each uses its family's highest listed price.
    FAMILIES = [
      ["gemini_decisions", /\Agemini-decision/, 100_000, 0],
      ["gemini", /-flash-lite/, 250_000, 1_500_000],
      ["gemini", /-pro\b/, 4_000_000, 18_000_000],
      ["gemini", /-flash\b/, 1_500_000, 7_500_000]
    ].freeze

    module_function

    def entry(provider, model)
      provider = provider.to_s
      model = model.to_s
      exact = ENTRIES.find { |e| e.provider == provider && e.model == model }
      return exact if exact
      family = FAMILIES.find { |p, pattern, _, _| p == provider && pattern.match?(model) }
      Entry.new(provider, model, family[2], family[3]) if family
    end

    def known?(provider, model) = !entry(provider, model).nil?

    # Idempotent. Creates the missing rows; with overwrite: true also resets existing rows to the registry figures.
    # Returns [provider, model, "created" | "updated" | "unchanged" | "kept"] per entry.
    def sync!(overwrite: false, extra: [])
      entries = ENTRIES + Array(extra).filter_map { |provider, model| entry(provider, model) unless ENTRIES.any? { |e| e.provider == provider.to_s && e.model == model.to_s } }
      ModelPrice.transaction do
        entries.map do |e|
          price = ModelPrice.find_or_initialize_by(provider: e.provider, model: e.model)
          if price.persisted? && !overwrite
            next [e.provider, e.model, "kept"]
          end
          state = price.new_record? ? "created" : "updated"
          price.assign_attributes(e.attributes)
          state = "unchanged" unless price.changed?
          price.save!
          [e.provider, e.model, state]
        end
      end
    rescue ActiveRecord::RecordNotUnique
      retry
    end

    # The models this environment's managed layers actually route to (deployment-pinned IDs included).
    def configured_models
      LayerConfig::SYSTEMS.keys.filter_map do |tier|
        target = LayerConfig.metadata(tier)
        [target["provider"], target["model"]] if target["model"].present?
      end.uniq
    rescue
      []
    end

    @synced = false
    # Once per process: makes sure every registry model and every configured layer model has a stored price.
    # Never raises, so pricing can never take Ask Billie down.
    def ensure_synced!
      # Tests call sync! directly; a per-process memo would make them order-dependent.
      return if @synced || Rails.env.test?
      sync!(extra: configured_models)
      @synced = true
    rescue => error
      Rails.logger.warn("[ai.pricing] sync skipped: #{error.class}")
    end

    def reset! = (@synced = false)

    # Managed models that ran in the last `days` with no price from either the table or the registry: the
    # administrative warning for spend that cannot be estimated.
    def unpriced_usage(days: 30)
      UsageEvent.where(route: "managed").where(created_at: days.days.ago..).group(:provider, :model).count.filter_map do |(provider, model), count|
        next if provider.blank? || model.blank?
        next if ModelPrice.priced?(provider, model)
        {provider: provider, model: model, requests: count}
      end
    end

    # Spending control for models with no known price. Off by default: an unpriced model still runs, its usage is
    # tracked (tokens and requests), and administrators see a warning. BILLIE_AI_BLOCK_UNPRICED=1 refuses instead.
    # Never during the owner's open-access window (Ai::AccessPolicy).
    def block_unpriced? = ENV["BILLIE_AI_BLOCK_UNPRICED"] == "1" && !AccessPolicy.open?
  end
end
