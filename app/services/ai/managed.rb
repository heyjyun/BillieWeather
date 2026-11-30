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

    def server_credentials = Rails.application.credentials

    # One server setting of one provider: encrypted credentials first, then ENV.
    def credential(key, name)
      server_credentials.dig(key.to_sym, name.to_sym).to_s.strip.presence || ENV["#{key.to_s.upcase}_#{name.to_s.upcase}"].to_s.strip
    end

    # OpenAI, the original BillieWeather AI account (kept for existing callers).
    def setting(name) = credential("openai", name)
    def api_key = setting(:api_key)
    def model = setting(:model)
    def reasoning_effort = setting(:reasoning_effort)

    def api_key_for(key) = (key.to_s == "openai") ? api_key : credential(key, :api_key)
    def model_for(key) = (key.to_s == "openai") ? model : credential(key, :model)

    def provider_configured?(key) = provider?(key) && api_key_for(key).present? && model_for(key).present?

    # Whether BillieWeather AI can run anything at all on this server.
    def configured?(task = nil) = order(task).any?

    # The configured providers for a task, in the internal fallback order.
    def order(task = nil)
      listed = task_order(task) || general_order || DEFAULT_ORDER
      listed.select { |key| provider_configured?(key) }
    end

    def task_order(task)
      return nil if task.blank?
      parse_list(ENV["BILLIE_AI_PROVIDERS_#{task.to_s.upcase}"]) || parse_list(server_credentials.dig(:ai_managed, :routing, task.to_sym)) ||
        # The Ask Billie agent follows Ask Billie unless it has its own order.
        ((task.to_s == Tasks::AGENT) ? task_order(Tasks::CHAT) : nil)
    end

    def general_order = parse_list(ENV["BILLIE_AI_PROVIDERS"]) || parse_list(server_credentials.dig(:ai_managed, :providers))

    # "openai, anthropic" or an array: known provider keys, in order, without duplicates. nil when empty.
    def parse_list(value)
      list = (value.is_a?(Array) ? value : value.to_s.split(/[\s,]+/)).map { |key| key.to_s.strip.downcase }.select { |key| provider?(key) }.uniq
      list.presence
    end

    def adapter(model: nil, provider: "openai")
      definition = self.provider(provider)
      definition.adapter_class.new(provider: definition.key, base_url: definition.base_url, api_key: api_key_for(definition.key),
        model: model.presence || model_for(definition.key), allow_private: false, retries: 0)
    end
  end
end
