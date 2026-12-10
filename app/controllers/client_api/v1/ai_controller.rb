module ClientApi
  module V1
    # BillieWeather AI for the apps: whether Ask Billie can answer (and who processes it), the plan, the
    # person's AI settings and usage, and the AI response language. Never a credential, a provider
    # catalog or a person's own connections: public apps have no AI Connections
    # (docs/architecture/ai-architecture-v2.md §2–§4).
    class AiController < BaseController
      include ActionController::Live

      before_action :authenticate_client!

      rate_limit to: 30, within: 1.minute, only: :ask, by: -> { current_user.id },
        with: -> { render json: {error: "rate_limited"}, status: :too_many_requests }

      def show
        view = Ai::SettingsView.new(current_user)
        preference = view.preference
        target = ask_billie_target
        render json: {
          conversation: target && {provider: target.name, route_key: Finance::AskBillie.routing_key(target)},
          managed: {name: view.name, configured: view.managed_available?, plan: view.plan.key,
                    plan_name: view.plan.name, renewal: view.subscription.renewal_state, usage: view.managed_usage.except(:since),
                    billing_enabled: view.billing.charges_enabled?},
          # Always empty. App builds from before 2026-11-30 require both lists to read this response.
          providers: [],
          connections: [],
          preferences: {managed_ai_enabled: preference.managed_ai_allowed?, agent_read_only: preference.agent_read_only,
                        monthly_token_limit: preference.monthly_token_limit, monthly_spend_limit_micros: preference.monthly_spend_limit_micros,
                        response_locale: preference.response_locale,
                        # Retired switches, reported as "off" for those app builds.
                        local_only: false, allow_cloud: true},
          usage: view.month_usage,
          # Ask Billie (global) suggested questions, only while that feature is on (docs/architecture/ask-billie-global.md).
          **app_suggestions,
          **ask_billie_state
        }
      end

      # PATCH {state: "allowed" | "denied"}: Ask Billie's account-level financial-data permission
      # (Finance::AskBilliePermission), shared with the website and every other app of this environment.
      def update_ask_billie_permission
        return head(:not_found) unless Finance::AskBillieGlobal.enabled?
        Finance::AskBilliePermission.update!(current_user, params[:state])
        render json: ask_billie_state
      rescue ArgumentError
        render json: {error: "invalid_permission"}, status: :unprocessable_entity
      end

      # {response_locale: "ja" | null}. null follows the interface language.
      def update_language
        preference = nil
        saved = current_user.with_lock do
          preference = Ai::Preference.for(current_user)
          preference.response_locale = params[:response_locale].presence
          preference.save
        end
        return render json: {response_locale: preference.response_locale} if saved
        render json: {error: "invalid"}, status: :unprocessable_entity
      end

      def ask
        return render json: {error: "consent_required"}, status: :unprocessable_entity unless params[:consent] == true
        return render json: {error: "too_large"}, status: :content_too_large if request.raw_post.bytesize > 96.kilobytes
        if Finance::AskBillieGlobal.enabled? && !ask_billie_consented?
          return render json: {error: "permission_required"}, status: :forbidden
        end
        target = ask_billie_target
        unless target && params[:route_key] == Finance::AskBillie.routing_key(target)
          return render json: {error: "route_changed"}, status: :conflict
        end
        I18n.with_locale(user_locale) do
          if request.headers["Accept"] == "text/event-stream"
            stream_answer(target)
          else
            render json: answer_for(target)
          end
        end
      rescue Finance::AskBillie::InvalidQuestion, Finance::AskBillieGlobal::InvalidQuestion, Ai::Error => error
        code = error.is_a?(Ai::Error) ? error.code.to_s : "invalid_question"
        render json: {error: code, message: error.message}, status: :unprocessable_entity
      end

      private

      def stream_answer(target)
        response.headers["Content-Type"] = "text/event-stream"
        response.headers["X-Accel-Buffering"] = "no"
        response.headers["Last-Modified"] = Time.now.httpdate
        stream = ActionController::Live::SSE.new(response.stream)
        begin
          result = answer_for(target) { |text| stream.write({text: text}, event: "delta") }
          stream.write(result, event: "done")
        rescue Finance::AskBillie::InvalidQuestion, Finance::AskBillieGlobal::InvalidQuestion, Ai::Error
          stream.write({code: "unavailable"}, event: "error")
        rescue ActionController::Live::ClientDisconnected
          nil
        ensure
          stream.close
        end
      end

      def answer_for(target, &on_delta)
        # Without the account's financial-data permission the server answers in general mode: no tools, no
        # records, whatever the app sends (docs/architecture/ask-billie-global.md#financial-data-permission).
        guidance = {}
        if Finance::AskBillieGlobal.enabled?
          assistant = Finance::AskBillieGlobal.new(current_user)
          messages = params[:messages]
          last_turn = Array(messages).last
          question = last_turn["content"] if last_turn.respond_to?(:key?) && last_turn["role"] == "user"
          financial_access = assistant.financial_access?
          product_help = Finance::ResponsePreference.requested(question) || Finance::AskBillieGuide.product_question?(question)
          if !financial_access || product_help
            # The financial thread can carry private user turns too. A standalone guide question
            # needs only its current text; existing signed general-mode conversations stay intact.
            result = assistant.answer_general((financial_access && product_help) ? [last_turn] : messages, &on_delta)
            return result.merge(financial_context: false, notice_texts: [], layout: Finance::BillieResponse.layout, response: app_response(result, false))
          end
          guidance = assistant.app_guidance(question)
        end
        result = scoped { Finance::AskBillie.new(current_user).call(messages: params[:messages], consent: true, target: target, read_only: true, instructions: guidance[:instructions], &on_delta) }
        result = result.merge(financial_context: true, disclaimer: guidance[:disclaimer], notice_texts: Finance::AskBillieGlobal.notice_texts(result[:notices])).compact if Finance::AskBillieGlobal.enabled?
        result.except(:forecast, :clarifications).merge(layout: Finance::BillieResponse.layout(monthly_summary: result[:monthly_summary]), response: app_response(result, true))
      end

      # The same validated billie-response/1 blocks as the website's history (Finance::BillieResponse#present), so the
      # apps and the website render one payload with one component set. The apps keep turns in memory only (D06).
      def app_response(result, financial)
        artifact = Finance::BillieResponse.artifact(result, financial_context: financial)
        Finance::BillieResponse.present(artifact, user: current_user, financial_access: financial, financial_context: financial)
      end

      def user_locale = current_user.locale.presence_in(I18n.available_locales.map(&:to_s)) || I18n.default_locale

      # Ask Billie (global) runs under its own consent; with the feature switched off the apps keep the
      # earlier behavior (the tool-capable route under the global BillieWeather AI consent).
      def scoped(&) = Finance::AskBillieGlobal.enabled? ? Finance::AskBillieGlobal.scope(&) : yield

      def ask_billie_target
        return Ai::Router.first_allowed(current_user, Ai::Tasks::AGENT, tools: true) unless Finance::AskBillieGlobal.enabled?
        Finance::AskBillieGlobal.new(current_user).app_target
      end

      def ask_billie_consented?
        Finance::AskBilliePermission.configured?(current_user) || Ai::Preference.for(current_user).managed_ai_allowed?
      end

      # {ask_billie: {permission:, available:, reason:, financial_access:}} while the feature is on.
      def ask_billie_state
        return {} unless Finance::AskBillieGlobal.visible_to?(current_user)
        assistant = Finance::AskBillieGlobal.new(current_user)
        availability = assistant.availability
        {ask_billie: {permission: Finance::AskBilliePermission.as_json(current_user), available: availability[:available],
                      reason: availability[:reason], financial_access: assistant.financial_access?}}
      end

      def app_suggestions
        return {} unless Finance::AskBillieGlobal.visible_to?(current_user)
        I18n.with_locale(user_locale) { {suggestions: Finance::AskBilliePageContext.new(user: current_user, page: "insights").suggestions.pluck(:text)} }
      end
    end
  end
end
