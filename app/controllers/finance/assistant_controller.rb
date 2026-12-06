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

    rate_limit to: 30, within: 1.minute, by: -> { current_user&.id || request.remote_ip }, only: :rate,
      with: -> { head :too_many_requests }

    def rate
      return head :content_too_large if request.raw_post.bytesize > 1024
      rating = request.delete? ? nil : params[:rating]
      return head :unprocessable_entity unless request.delete? || AssistantFeedback::RATINGS.include?(rating)
      render json: {rating: MessageRating.apply!(current_user, params[:id], rating)}
    rescue ActiveRecord::RecordNotFound
      head :not_found
    end

    # Panel state: history, suggestions for this page, the account's financial-data permission, whether answers
    # are available, from whom, and if not, why (an actionable reason code).
    def show
      context = AskBilliePageContext.new(user: current_user, page: params[:page], record_id: params[:record_id])
      assistant = AskBillieGlobal.new(current_user)
      availability = assistant.availability
      financial_access = assistant.financial_access?
      ratings = MessageRating.history(current_user)
      render json: {
        available: availability[:available], reason: availability[:reason], provider: availability[:provider],
        permission: AskBilliePermission.as_json(current_user), financial_access: financial_access, read_only: true,
        context: {page: context.page, label: context.label}, suggestions: context.suggestions,
        jurisdiction: assistant.jurisdiction[:country],
        messages: ConversationHistory.page(current_user, book_key: nil, financial_access: financial_access, ratings: ratings),
        # Rights of access and erasure (docs/architecture/conversation-history.md).
        history: {export_url: finance_assistant_history_export_path, export_label: t("billie.response.history.export"),
                  delete_label: t("billie.response.history.delete_turn"), delete_confirm: t("billie.response.history.delete_turn_confirm")}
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

    # PATCH {state: "allowed" | "denied"}: the account-level financial-data permission (first-use prompt, or
    # Settings › Privacy & Permissions › Ask Billie with return_to=settings, which redirects back).
    def update_permission
      state = AskBilliePermission.update!(current_user, params[:state])
      return redirect_to(finance_settings_category_path("privacy", anchor: "settings-ask-billie"), status: :see_other, notice: t("billie.ask_billie_global.permission.saved")) if params[:return_to] == "settings"
      render json: {permission: AskBilliePermission.as_json(current_user), financial_access: state == "allowed" && AskBillieGlobal.new(current_user).financial_access?}
    rescue ArgumentError
      return redirect_to(finance_settings_category_path("privacy", anchor: "settings-ask-billie"), status: :see_other, alert: t("billie.ask_billie_global.permission.invalid")) if params[:return_to] == "settings"
      render json: {error: "invalid_permission"}, status: :unprocessable_entity
    end

    # Deletes the website conversation (the apps' book conversations are cleared from each book, or all at once
    # through Finance::AssistantHistoryController#destroy_all).
    def destroy
      render json: {deleted: ConversationHistory.delete_book!(current_user, nil)}
    end

    private

    def ask(&on_delta)
      # Any financial_context the browser sends is ignored: the account permission decides (AskBillieGlobal#ask).
      AskBillieGlobal.new(current_user).ask(question: params[:question], page: params[:page], record_id: params[:record_id], request_id: params[:request_id].presence, &on_delta)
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
