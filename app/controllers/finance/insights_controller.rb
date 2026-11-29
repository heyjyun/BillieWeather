module Finance
  class InsightsController < BaseController
    skip_before_action :load_finance_profile, only: [:chat, :agent]
    rate_limit to: 10, within: 1.minute, by: -> { current_user&.id || request.remote_ip }, only: [:chat, :agent],
      with: -> { render json: {error: I18n.t("billie.insight_chat.errors.rate_limited")}, status: :too_many_requests }

    def show
      load_insights
    end

    def generate
      provider = (params[:provider] == "openai") ? "openai" : "rules"
      if provider == "openai" && current_user.finance_insights.general.where(source: "openai").where("generated_at > ?", 1.minute.ago).exists?
        load_insights
        flash.now[:alert] = I18n.t("billie.backend.analysis_wait")
        return render :show, status: :too_many_requests
      end
      generator = InsightGenerator.new(user: current_user, provider: provider, consent: params[:consent] == "1", kind: "general")
      generator.call
      notice = if provider == "openai"
        I18n.t("billie.backend.analysis_generated")
      else
        I18n.t("billie.backend.basic_analysis_refreshed")
      end
      redirect_to finance_insights_path, notice: notice
    rescue InsightGenerator::Error => error
      load_insights
      flash.now[:alert] = error.message
      render :show, status: :unprocessable_entity
    end

    # "Ask Billie": one answer for the conversation the browser sends. Nothing is stored.
    def chat
      raw = params[:messages]
      messages = raw.is_a?(Array) ? raw.last(InsightChat::MAX_TURNS).filter_map { |message| message.permit(:role, :content).to_h if message.is_a?(ActionController::Parameters) } : []
      chat = InsightChat.new(user: current_user, messages: messages, consent: params[:consent].to_s == "1")
      render json: {answer: chat.call, provider: chat.provider_name}
    rescue InsightChat::Error => error
      render json: {error: error.message}, status: :unprocessable_entity
    end

    # Requires the same consent as Ask Billie. Tool results come from BillieWeather's own services;
    # write tools return previews only (Ai::Tools), which the browser confirms via commands#execute.
    def agent
      return render json: {error: I18n.t("billie.insight_chat.errors.consent_required")}, status: :unprocessable_entity unless params[:consent].to_s == "1"
      raw = params[:messages]
      messages = raw.is_a?(Array) ? raw.last(InsightChat::MAX_TURNS).filter_map { |message| message.permit(:role, :content).to_h if message.is_a?(ActionController::Parameters) } : []
      messages = messages.select do |message|
        role, content = message.values_at("role", "content")
        max_length = role == "assistant" ? InsightChat::MAX_ANSWER_LENGTH : InsightChat::MAX_MESSAGE_LENGTH
        %w[user assistant].include?(role) && content.is_a?(String) && content.present? && content.length <= max_length
      end.drop_while { |message| message["role"] != "user" }
      return render json: {error: I18n.t("billie.insight_chat.errors.invalid_question")}, status: :unprocessable_entity unless messages.last&.dig("role") == "user"
      currency = Profile.find_by(user_id: current_user.id)&.currency || "USD"
      executor = SmartCommand::Executor.new(user: current_user, urls: {pages: Hash.new(finance_dashboard_path), transactions: ->(filters) { finance_transactions_path(filters) }},
        money: ->(amount) { helpers.finance_money(amount, currency) }, category_label: ->(name) { DefaultCategories.label(name) })
      language = InsightGenerator::OUTPUT_LANGUAGES.fetch(I18n.locale.to_s, "English")
      result = Ai::Agent.new(user: current_user, tools: Ai::Tools.new(user: current_user, executor: executor, skill: params[:skill]), messages: messages,
        locale_instruction: "Reply in #{language} unless the person writes in another language.").run
      events = current_user.ai_usage_events.where(id: result.usage_event_ids).to_a
      exact = events.all? { |e| e.usage_reported && e.provider_attempts == 1 }
      usage = {requests: events.size, tokens: (events.sum(&:tokens) if exact),
        estimated_cost_micros: (events.sum(&:cost_micros) if exact && events.all? { |e| e.accounted_cost_micros.present? })}
      render json: {answer: result.text.first(InsightChat::MAX_ANSWER_LENGTH), provider: result.provider_name,
                    proposals: result.proposals, sources: result.sources.uniq, monthly_summary: result.monthly_summary, usage: usage.compact}
    rescue Ai::Error => error
      render json: {error: error.message, code: error.code}, status: :unprocessable_entity
    end

    private

    def load_insights
      @scheduled_review = ScheduledReview.refresh(current_user)
      @snapshot = Snapshot.new(user: current_user).to_h
      @insight = current_user.finance_insights.general.latest_first.first
      @insight_stale = insight_stale?(@insight)
      @ai_available = InsightGenerator.ai_available?(current_user)
      @ask_billie_target = Ai::Router.first_allowed(current_user, Ai::Tasks::AGENT, tools: true)
      @ask_billie_uses_tools = @ask_billie_target.present?
      unless @ask_billie_uses_tools || Ai::Preference.for(current_user).task_overrides.key?(Ai::Tasks::AGENT)
        @ask_billie_target = Ai::Router.first_allowed(current_user, Ai::Tasks::CHAT)
      end
    end
  end
end
