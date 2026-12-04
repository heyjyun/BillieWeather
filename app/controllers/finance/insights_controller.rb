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
      if provider == "openai" && current_user.finance_insights.general.managed.where("generated_at > ?", 1.minute.ago).exists?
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
      render json: AskBillie.new(current_user).call(messages: params[:messages], consent: true, skill: params[:skill])
    rescue AskBillie::InvalidQuestion => error
      render json: {error: error.message}, status: :unprocessable_entity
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
      @ai_unavailable_reason = @ai_available ? nil : InsightGenerator.ai_unavailable_reason(current_user)
      @ask_billie_target = Ai::Router.first_allowed(current_user, Ai::Tasks::AGENT, tools: true)
      @ask_billie_uses_tools = @ask_billie_target.present?
      unless @ask_billie_uses_tools || Ai::Preference.for(current_user).task_overrides.key?(Ai::Tasks::AGENT)
        @ask_billie_target = Ai::Router.first_allowed(current_user, Ai::Tasks::CHAT)
      end
      @ask_billie_unavailable_reason = @ask_billie_target ? nil : InsightGenerator.ai_unavailable_reason(current_user, Ai::Tasks::CHAT)
      # AI Insight 2.0 §7: a personalized placeholder suggestion, reusing @snapshot above (no extra
      # query). nil for a brand-new account with nothing to say yet — never a fabricated finding.
      @insight_suggestion = InsightSuggestion.for(current_user, snapshot: @snapshot)
    end
  end
end
