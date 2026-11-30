module Ai
  # BillieWeather AI: the only AI that public surfaces (Web, the Stable, Windows and mobile apps) use
  # (docs/architecture/ai-architecture-v2.md §2–§4). An internal registry of BillieWeather's own provider
  # accounts, configured on the server only, never by a person and never sent to a client:
  #
  #   credentials `openai:    {api_key:, model:, reasoning_effort:}`  or ENV OPENAI_API_KEY / OPENAI_MODEL / OPENAI_REASONING_EFFORT
  #   credentials `anthropic: {api_key:, model:}`                     or ENV ANTHROPIC_API_KEY / ANTHROPIC_MODEL
  #   credentials `gemini:    {api_key:, model:}`                     or ENV GEMINI_API_KEY / GEMINI_MODEL
  #
  # Order (explicit fallback list, primary first), credentials `ai_managed: {providers:, routing: {task: [...]}}`
  # or ENV BILLIE_AI_PROVIDERS="openai,anthropic" and BILLIE_AI_PROVIDERS_<TASK> (CHAT, INSIGHTS,
  # CATEGORIZE, AGENT; the agent follows CHAT). ENV orders win over credential orders, so operators can
  # reorder without re-encrypting. Without an order only OpenAI is used, which was the behaviour before the
  # registry. A provider that is listed but not configured (no key or no model) is skipped; nothing
  # that is not listed is ever tried. Administrators can put a provider first for a task, and choose
  # its model, from the plan's routing table (/supportadmin/ai: `chat=anthropic:claude-model`).
  module Managed
    Provider = Data.define(:key, :name, :adapter, :base_url, :structured, :tools, :streaming) do
      def adapter_class = "Ai::Adapters::#{adapter}".constantize
    end

    PROVIDERS = [
      Provider.new(key: "openai", name: "OpenAI", adapter: "OpenaiResponses", base_url: "https://api.openai.com/v1", structured: :json_schema, tools: true, streaming: true),
      Provider.new(key: "anthropic", name: "Anthropic", adapter: "AnthropicMessages", base_url: "https://api.anthropic.com", structured: :tool, tools: true, streaming: true),
      # Gemini through its OpenAI-compatible endpoint (Ai::Adapters::OpenaiChat).
      Provider.new(key: "gemini", name: "Google Gemini", adapter: "OpenaiChat", base_url: "https://generativelanguage.googleapis.com/v1beta/openai", structured: :json_schema, tools: true, streaming: true)
    ].freeze
    BY_KEY = PROVIDERS.index_by(&:key).freeze
    KEYS = BY_KEY.keys.freeze
    DEFAULT_ORDER = %w[openai].freeze
    NAME = "BillieWeather AI"

    module_function

    def provider(key) = BY_KEY.fetch(key.to_s)
    def provider?(key) = BY_KEY.key?(key.to_s)

    def development_infrastructure? = Rails.env.development? || (Rails.env.production? && ENV["BILLIE_DB_ENV"] == "development")

    def server_credentials
      return {} if Rails.env.test?
      return Rails.application.credentials unless development_infrastructure?
      # A shared legacy credentials.yml.enc can also contain Production configuration.
      # Development reads only a separately provisioned environment-specific file.
      store = Rails.application.credentials
      store.content_path.basename.to_s == "development.yml.enc" ? store : {}
    end

    # One server setting of one provider: encrypted credentials first, then ENV.
    def credential(key, name)
      variable = "#{key.to_s.upcase}_#{name.to_s.upcase}"
      variable = "BILLIE_DEVELOPMENT_#{variable}" if development_infrastructure?
      server_credentials.dig(key.to_sym, name.to_sym).to_s.strip.presence || ENV[variable].to_s.strip
    end

    # OpenAI, the original BillieWeather AI account (kept for existing callers).
    def setting(name) = credential("openai", name)
    def api_key = setting(:api_key)
    def model = setting(:model)
    def reasoning_effort = setting(:reasoning_effort)

    def api_key_for(key) = (key.to_s == "openai") ? api_key : credential(key, :api_key)
    GEMINI_PROFILE = {"S1" => "gemini-decision-1", "S2" => "gemini-3.5-flash-lite", "S3" => "gemini-3.8-flash"}.freeze

    def model_for(key)
      return model if key.to_s == "openai"
      credential(key, :model).presence || (GEMINI_PROFILE["S2"] if gemini_profile?(key))
    end

    def gemini_profile?(key) = key.to_s == "gemini" && ENV["BILLIE_AI_GEMINI_PROFILE"] == "baie"

    def provider_configured?(key, tier = nil)
      provider?(key) && CredentialRegistry.managed_key(key, tier).present? && (model_for(key).present? || (tier && ENV["BILLIE_AI_#{key.upcase}_#{tier}_MODEL"].present?))
    end

    # Whether BillieWeather AI can run anything at all on this server.
    def configured?(task = nil)
      CredentialRegistry.live_enabled? && (task ? order(task).any? : Tasks::ALL.any? { |key| order(key).any? })
    end

    # The configured providers for a task, in the internal fallback order.
    def fallback_authorized? = ENV["BILLIE_AI_ALLOW_FALLBACK"] == "1"
    def configured_order(task) = task_order(task) || general_order || DEFAULT_ORDER

    def order(task = nil)
      listed = configured_order(task)
      listed = listed.first(1) unless fallback_authorized?
      listed.select { |key| provider_configured?(key, Router.tier(task)) }
    end

    def task_order(task)
      return nil if task.blank?
      parse_list(ENV["BILLIE_AI_PROVIDERS_#{task.to_s.upcase}"]) || parse_list(server_credentials.dig(:ai_managed, :routing, task.to_sym)) ||
        parse_list(ENV["BILLIE_AI_#{Router.tier(task)}_PROVIDERS"]) ||
        # The Ask Billie agent follows Ask Billie unless it has its own order.
        case task.to_s
        when Tasks::AGENT then task_order(Tasks::CHAT)
        when Tasks::ADVANCED_INSIGHTS then task_order(Tasks::INSIGHTS)
        end
    end

    def general_order = parse_list(ENV["BILLIE_AI_PROVIDERS"]) || parse_list(server_credentials.dig(:ai_managed, :providers))

    # "openai, anthropic" or an array: known provider keys, in order, without duplicates. nil when empty.
    def parse_list(value)
      return if value.blank?
      (value.is_a?(Array) ? value : value.to_s.split(/[\s,]+/)).map { |key| key.to_s.strip.downcase }.uniq
    end

    def tier_model(provider, task)
      tier = Router.tier(task)
      return unless tier
      ENV["BILLIE_AI_#{provider.upcase}_#{tier}_MODEL"].presence || (GEMINI_PROFILE[tier] if gemini_profile?(provider))
    end

    def adapter(model: nil, provider: "openai", tier: nil)
      if provider == "gemini" && model == "gemini-decision-1"
        return Adapters::GeminiDecision.new(provider: provider, model: model, api_key: CredentialRegistry.managed_key(provider, tier),
          base_url: "https://generativelanguage.googleapis.com/v1beta", retries: 0)
      end
      definition = self.provider(provider)
      definition.adapter_class.new(provider: definition.key, base_url: definition.base_url, api_key: CredentialRegistry.managed_key(definition.key, tier),
        model: model.presence || model_for(definition.key), allow_private: false, retries: 0)
    end
  end
end
