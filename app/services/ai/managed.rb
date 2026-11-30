module Ai
  # Product intelligence runs only on the provider assigned to the requested tier.
  # Other definitions remain available for historical price and usage records.
  module Managed
    Provider = Data.define(:key, :name, :adapter, :base_url, :structured, :tools, :streaming) do
      def adapter_class = "Ai::Adapters::#{adapter}".constantize
    end

    PROVIDERS = [
      Provider.new(key: "typesafe", name: "TypeSafe Jev", adapter: "JevDecision", base_url: "https://api.typesafe.ai/v1", structured: :choice, tools: false, streaming: false),
      Provider.new(key: "openai", name: "OpenAI", adapter: "OpenaiResponses", base_url: "https://api.openai.com/v1", structured: :json_schema, tools: true, streaming: true),
      Provider.new(key: "anthropic", name: "Anthropic", adapter: "AnthropicMessages", base_url: "https://api.anthropic.com", structured: :tool, tools: true, streaming: true),
      # Gemini through its OpenAI-compatible endpoint (Ai::Adapters::OpenaiChat).
      Provider.new(key: "gemini", name: "Google Gemini", adapter: "OpenaiChat", base_url: "https://generativelanguage.googleapis.com/v1beta/openai", structured: :json_schema, tools: true, streaming: true)
    ].freeze
    BY_KEY = PROVIDERS.index_by(&:key).freeze
    KEYS = BY_KEY.keys.freeze
    NAME = "BillieWeather AI"

    module_function

    def provider(key) = BY_KEY.fetch(key.to_s)
    def provider?(key) = BY_KEY.key?(key.to_s)

    def development_infrastructure? = Rails.env.development? || (Rails.env.production? && ENV["BILLIE_DB_ENV"] == "development")

    def provider_configured?(key, tier = nil) = LayerConfig.target(tier)&.processor == key
    def configured?(task = nil) = CredentialRegistry.live_enabled? && (task ? order(task).any? : Tasks::ALL.any? { |t| order(t).any? })
    def configured_order(task) = Router.tier(task) ? [LayerConfig.provider(Router.tier(task))] : []
    def order(task = nil) = configured_order(task).select { |provider| provider_configured?(provider, Router.tier(task)) }
  end
end
