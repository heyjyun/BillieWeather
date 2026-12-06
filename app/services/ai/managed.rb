module Ai
  # Product intelligence runs only on the provider assigned to the requested tier.
  # Other definitions remain available for historical price and usage records. Events of the retired
  # TypeSafe Jev S1 provider keep their stored provider and model and display without a provider name.
  module Managed
    # Interface capabilities (structured output, tools, streaming) come from Ai::CapabilityRegistry
    # (config/ai/capabilities.v1.json), the single capability source; this list only names each managed provider.
    Provider = Data.define(:key, :name, :base_url) do
      def interface = CapabilityRegistry.interface_for_provider(key)
      def adapter = interface.adapter
      def structured = interface.structured&.to_sym
      def tools = interface.tools
      def streaming = interface.streaming.present?

      # Interface + model preflight. Without a model only the interface is checked (historical callers).
      def supports_request?(request, stream:, require_tools:, model: nil)
        return CapabilityRegistry.supports?(provider: key, model: model, request: request, stream: stream, require_tools: require_tools) if model
        api = interface
        return false if (require_tools || request.tools.present?) && !api.tools
        return false if request.schema && !api.structured
        return false if stream && !api.streams?(request.schema || request.tools.present?)
        return false if api.tasks && !api.tasks.include?(request.task)
        true
      end

      def capability_manifest = CapabilityRegistry.manifest(key)

      def adapter_class = "Ai::Adapters::#{adapter}".constantize
    end

    PROVIDERS = [
      # S1: Google's discriminative System One model through the native Decisions API (POST /v1beta/decisions).
      Provider.new(key: "gemini_decisions", name: "Google Gemini Decisions", base_url: "https://generativelanguage.googleapis.com/v1beta"),
      Provider.new(key: "openai", name: "OpenAI", base_url: "https://api.openai.com/v1"),
      Provider.new(key: "anthropic", name: "Anthropic", base_url: "https://api.anthropic.com"),
      # Gemini through its OpenAI-compatible endpoint (Ai::Adapters::OpenaiChat).
      Provider.new(key: "gemini", name: "Google Gemini", base_url: "https://generativelanguage.googleapis.com/v1beta/openai")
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
