require_relative "billie_method_stub"

# Configures BillieWeather AI's managed providers (Ai::Managed) for one block, through ENV only:
# encrypted credentials and every other managed setting are hidden, so a test sees exactly the
# providers it names. Include BillieMethodStub alongside.
module ManagedAiHelpers
  MANAGED_ENV = %w[OPENAI_API_KEY OPENAI_MODEL OPENAI_REASONING_EFFORT ANTHROPIC_API_KEY ANTHROPIC_MODEL GEMINI_API_KEY GEMINI_MODEL
    BILLIE_AI_ALLOW_FALLBACK BILLIE_AI_PROVIDERS BILLIE_AI_PROVIDERS_CHAT BILLIE_AI_PROVIDERS_INSIGHTS BILLIE_AI_PROVIDERS_CATEGORIZE BILLIE_AI_PROVIDERS_AGENT].freeze

  # Each provider argument is its model name (nil = not configured). Keys are "managed-secret" for
  # OpenAI and "<provider>-managed-secret" otherwise.
  def with_providers(openai: nil, anthropic: nil, gemini: nil, order: nil, **task_orders, &block)
    values = MANAGED_ENV.to_h { |name| [name, nil] }
    {"OPENAI" => openai, "ANTHROPIC" => anthropic, "GEMINI" => gemini}.each do |prefix, model|
      next unless model
      values["#{prefix}_API_KEY"] = (prefix == "OPENAI") ? "managed-secret" : "#{prefix.downcase}-managed-secret"
      values["#{prefix}_MODEL"] = model
    end
    values["BILLIE_AI_ALLOW_FALLBACK"] = "1" if order.to_s.include?(",")
    values["BILLIE_AI_PROVIDERS"] = order
    task_orders.each { |task, list| values["BILLIE_AI_PROVIDERS_#{task.to_s.upcase}"] = list }
    stub_method(Ai::Managed, :server_credentials, {}) { with_managed_env(values, &block) }
  end

  # BillieWeather AI on its OpenAI account only: the default before the managed registry.
  def with_managed(&block) = with_providers(openai: "managed-model", &block)

  # BillieWeather AI on Gemini only (OpenAI-compatible Chat Completions answers).
  def with_gemini(&block) = with_providers(gemini: "gemini-test", order: "gemini", &block)

  private

  def with_managed_env(values)
    previous = values.keys.to_h { |key| [key, ENV[key]] }
    values.each { |key, value| ENV[key] = value }
    yield
  ensure
    previous.each { |key, value| ENV[key] = value }
  end
end
