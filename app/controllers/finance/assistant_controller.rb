module Finance
  # JSON endpoints of the global Ask Billie panel (docs/architecture/ask-billie-global.md).
  #
  # Deliberately not a Finance::BaseController: the panel is not a module page (no sidebar module,
  # no profile bootstrapping, no HTML). Every endpoint answers 404 while the feature flag is off, needs a
  # signed-in person, is refused to Explore Demo visitors (who never spend BillieWeather AI), and only
  # reads and writes the signed-in person's own rows.
  class AssistantController < ApplicationController
    MAX_BODY = 32.kilobytes

    before_action :no_store
    before_action :require_feature
    before_action :authenticate_user!
    before_action :refuse_demo
    # Inherited by AssistantStreamsController; one shared per-person budget for both endpoints.
    rate_limit to: 10, within: 1.minute, by: -> { current_user&.id || request.remote_ip }, only: :create, scope: "finance/assistant",
      with: -> { render json: {error: I18n.t("billie.insight_chat.errors.rate_limited"), code: "rate_limited"}, status: :too_many_requests }

    # Panel state: history, suggestions for this page, whether answers are available and from whom.
    def show
      context = AskBilliePageContext.new(user: current_user, page: params[:page], record_id: params[:record_id])
      target = Ai::Router.first_allowed(current_user, Ai::Tasks::CHAT)
      preference = Ai::Preference.for(current_user)
      render json: {
        available: target.present?, provider: target&.name, managed_ai_allowed: preference.managed_ai_allowed?,
        agent_tools: Ai::Router.available?(current_user, Ai::Tasks::AGENT, tools: true), read_only: true,
        context: {page: context.page, label: context.label}, suggestions: context.suggestions,
        jurisdiction: AskBillieGlobal.new(current_user).jurisdiction[:country],
        messages: current_user.finance_assistant_messages.recent(40).map(&:as_json)
      }
    end

    # One answer, as JSON (the fallback when the browser cannot read a stream).
    def create
      return render json: {error: "too_large"}, status: :content_too_large if request.raw_post.bytesize > MAX_BODY
      render json: ask.to_h
    rescue AskBillieGlobal::InvalidQuestion => error
      render json: {error: error.message, code: "invalid_question"}, status: :unprocessable_entity
    rescue Ai::Error => error
      render json: error_body(error), status: error_status(error)
    end

    # Deletes the person's whole Ask Billie history.
    def destroy
      render json: {deleted: current_user.finance_assistant_messages.delete_all}
    end

    private

    def ask(&on_delta)
      AskBillieGlobal.new(current_user).ask(question: params[:question], page: params[:page], record_id: params[:record_id],
        financial_context: ActiveModel::Type::Boolean.new.cast(params[:financial_context]) == true, &on_delta)
    end

    def require_feature
      head :not_found unless AskBillieGlobal.enabled?
    end

    def refuse_demo
      render json: {error: "demo_sign_up_required"}, status: :forbidden if current_user.demo?
    end

    def error_body(error) = {error: error.message, code: error.code.to_s}

    def error_status(error)
      case error.code
      when :limit_reached, :rate_limited, :quota then :too_many_requests
      when :consent_required, :blocked_by_policy then :forbidden
      when :not_configured, :unavailable, :timeout then :service_unavailable
      else :unprocessable_entity
      end
    end
  end
end
