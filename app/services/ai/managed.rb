module Ai
  # BillieWeather AI: inference on BillieWeather's own OpenAI account (encrypted credentials
  # `openai: api_key/model/reasoning_effort`, ENV OPENAI_* as fallback). Which model a person gets
  # is decided by their plan's routing (Ai::Plan#model_for).
  module Managed
    module_function

    def setting(name)
      Rails.application.credentials.dig(:openai, name).to_s.strip.presence || ENV["OPENAI_#{name.to_s.upcase}"].to_s.strip
    end

    def api_key = setting(:api_key)
    def model = setting(:model)
    def reasoning_effort = setting(:reasoning_effort)
    def configured? = api_key.present? && model.present?

    def adapter(model: nil)
      Adapters::OpenaiResponses.new(provider: "billieweather", base_url: "https://api.openai.com/v1", api_key: api_key, model: model.presence || self.model, allow_private: false, retries: 0)
    end
  end
end
