module Finance
  # The Web and native conversations share one tenant-scoped executor and one response contract.
  class AskBillie
    class InvalidQuestion < StandardError; end

    def self.routing_key(target)
      Digest::SHA256.hexdigest([target.kind, target.provider, target.model, target.tier, target.revision, target.connection&.id, target.connection&.updated_at&.iso8601(6)].to_json)
    end

    def initialize(user)
      @user = user
    end

    def call(messages:, consent:, skill: nil, read_only: false, target: nil)
      raise Ai::Error, :consent_required unless consent
      raise InvalidQuestion, I18n.t("billie.insight_chat.errors.invalid_question") unless messages.is_a?(Array)
      messages = messages.last(InsightChat::MAX_TURNS).filter_map do |message|
        next unless message.is_a?(Hash) || message.is_a?(ActionController::Parameters)
        role, content = message["role"], message["content"]
        maximum = (role == "assistant") ? InsightChat::MAX_ANSWER_LENGTH : InsightChat::MAX_MESSAGE_LENGTH
        {role: role, content: content} if %w[user assistant].include?(role) && content.is_a?(String) && content.present? && content.length <= maximum
      end.drop_while { |message| message[:role] != "user" }
      raise InvalidQuestion, I18n.t("billie.insight_chat.errors.invalid_question") unless messages.last&.fetch(:role) == "user"

      routes = Rails.application.routes.url_helpers
      currency = Profile.find_by(user_id: @user.id)&.currency || "USD"
      executor = SmartCommand::Executor.new(user: @user, urls: {pages: Hash.new(routes.finance_dashboard_path),
                                                                transactions: ->(filters) { routes.finance_transactions_path(filters) }},
        money: ->(amount) { ApplicationController.helpers.finance_money(amount, currency) }, category_label: ->(name) { DefaultCategories.label(name) })
      language = InsightGenerator.output_language(@user)
      instructions = "Reply in #{language} unless the person writes in another language."
      instructions += " This session reads the website ledger only. Any change needs a separate review in BillieWeather." if read_only
      tools = Ai::Tools.new(user: @user, executor: executor, skill: skill, read_only: read_only)
      result = Ai::Agent.new(user: @user, tools: tools, messages: messages, locale_instruction: instructions).run(target: target)
      events = @user.ai_usage_events.where(id: result.usage_event_ids).to_a
      exact = events.all? { |event| event.usage_reported && event.provider_attempts == 1 }
      usage = {requests: events.size, tokens: (events.sum(&:tokens) if exact),
               estimated_cost_micros: (events.sum(&:cost_micros) if exact && events.all? { |event| event.accounted_cost_micros.present? })}
      {answer: result.text.first(InsightChat::MAX_ANSWER_LENGTH), provider: result.provider_name,
       proposals: result.proposals, sources: result.sources.uniq, monthly_summary: result.monthly_summary, usage: usage.compact}
    end
  end
end
