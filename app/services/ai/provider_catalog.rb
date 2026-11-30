module Ai
  # LEGACY: the connection options of the retired website AI Connections. Kept only so legacy
  # Ai::Connection rows still validate and Adapters::OpenaiChat knows each OpenAI-compatible API's
  # structured-output mode. Never shown to anyone and never used for routing: public AI is
  # BillieWeather AI only (Ai::Managed, docs/architecture/ai-architecture-v2.md).
  #
  #   availability: "available" | "experimental" | "unavailable"
  #   family:       managed | subscription | api_key | local | agent
  module ProviderCatalog
    Definition = Data.define(:key, :name, :family, :availability, :adapter, :base_url, :default_model, :requires_secret,
      :custom_endpoint, :local, :private_network, :structured, :tools, :streaming, :reason_key, :alternative) do
      def connectable? = availability != "unavailable" && family != "managed" && (!local || Ai::EndpointGuard.private_allowed?) && (!private_network || Ai::EndpointGuard.private_allowed?)
      def adapter_class = "Ai::Adapters::#{adapter}".constantize
      def capability_list = {"structured_output" => structured, "tool_calls" => tools, "streaming" => streaming}.select { |_, v| v.present? }.keys
    end

    def self.define(key, name, family, availability, adapter: nil, base_url: nil, default_model: nil, requires_secret: false, custom_endpoint: false,
      local: false, private_network: false, structured: :json_schema, tools: true, streaming: true, reason_key: nil, alternative: nil)
      Definition.new(key:, name:, family:, availability:, adapter:, base_url:, default_model:, requires_secret:, custom_endpoint:, local:,
        private_network:, structured:, tools:, streaming:, reason_key:, alternative:)
    end
    private_class_method :define

    ALL = [
      define("billieweather", "BillieWeather AI", :managed, "available", adapter: "OpenaiResponses"),
      # OpenAI "Sign in with ChatGPT" requires waitlist approval for remotely hosted apps.
      define("chatgpt", "ChatGPT", :subscription, "unavailable", reason_key: "chatgpt", alternative: "openai"),
      # Anthropic does not permit third-party apps to use Claude.ai login or plan credentials.
      define("claude", "Claude", :subscription, "unavailable", reason_key: "claude", alternative: "anthropic"),
      # Hosted and commercial apps require the approved Sign in with ChatGPT integration.
      define("codex", "Codex", :subscription, "unavailable", reason_key: "codex", alternative: "openai"),
      define("openai", "OpenAI API", :api_key, "available", adapter: "OpenaiResponses", base_url: "https://api.openai.com/v1", requires_secret: true),
      define("anthropic", "Anthropic API", :api_key, "available", adapter: "AnthropicMessages", base_url: "https://api.anthropic.com", requires_secret: true, structured: :tool),
      define("gemini", "Google Gemini", :api_key, "available", adapter: "OpenaiChat", base_url: "https://generativelanguage.googleapis.com/v1beta/openai", requires_secret: true),
      define("deepseek", "DeepSeek", :api_key, "available", adapter: "OpenaiChat", base_url: "https://api.deepseek.com", requires_secret: true, structured: :json_object),
      define("openrouter", "OpenRouter", :api_key, "available", adapter: "OpenaiChat", base_url: "https://openrouter.ai/api/v1", requires_secret: true),
      define("openai_compatible", "Custom OpenAI-compatible", :api_key, "available", adapter: "OpenaiChat", requires_secret: true, custom_endpoint: true, structured: :json_object),
      define("ollama", "Ollama", :local, "available", adapter: "OpenaiChat", base_url: "http://127.0.0.1:11434/v1", local: true, custom_endpoint: true),
      define("lmstudio", "LM Studio", :local, "available", adapter: "OpenaiChat", base_url: "http://127.0.0.1:1234/v1", local: true, custom_endpoint: true),
      define("llamacpp", "llama.cpp", :local, "available", adapter: "OpenaiChat", base_url: "http://127.0.0.1:8080/v1", local: true, custom_endpoint: true, structured: :json_object, tools: false),
      define("local_compatible", "Other local server", :local, "available", adapter: "OpenaiChat", local: true, custom_endpoint: true, structured: :json_object, tools: false),
      # Owner-level gateway credential: loopback or private network only. Its OpenAI-compatible
      # endpoint is off by default (gateway.http.endpoints.chatCompletions.enabled).
      define("openclaw", "OpenClaw", :agent, "experimental", adapter: "OpenaiChat", base_url: "http://127.0.0.1:18789/v1", default_model: "openclaw/default",
        requires_secret: true, custom_endpoint: true, private_network: true, structured: nil, reason_key: "openclaw")
    ].freeze
    BY_KEY = ALL.index_by(&:key).freeze

    def self.key?(key) = BY_KEY.key?(key.to_s)
    def self.fetch(key) = BY_KEY.fetch(key.to_s)
    def self.connectable_keys = ALL.select(&:connectable?).map(&:key)
  end
end
