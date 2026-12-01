module ClientApi
  module V1
    # BillieWeather AI for the apps: whether Ask Billie can answer (and who processes it), the plan, the
    # person's AI settings and usage, and the AI response language. Never a credential, a provider
    # catalog or a person's own connections: public apps have no AI Connections
    # (docs/architecture/ai-architecture-v2.md §2–§4).
    class AiController < BaseController
      before_action :authenticate_client!

      rate_limit to: 30, within: 1.minute, only: :ask, by: -> { current_user.id },
        with: -> { render json: {error: "rate_limited"}, status: :too_many_requests }

      def show
        view = Ai::SettingsView.new(current_user)
        preference = view.preference
        target = Ai::Router.first_allowed(current_user, Ai::Tasks::AGENT, tools: true)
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
          **app_suggestions
        }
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
        target = Ai::Router.first_allowed(current_user, Ai::Tasks::AGENT, tools: true)
        unless target && params[:route_key] == Finance::AskBillie.routing_key(target)
          return render json: {error: "route_changed"}, status: :conflict
        end
        I18n.with_locale(user_locale) do
          guidance = {}
          if Finance::AskBillieGlobal.enabled?
            question = Array(params[:messages]).rfind { |message| message.respond_to?(:[]) && message["role"] == "user" }&.dig("content")
            guidance = Finance::AskBillieGlobal.new(current_user).app_guidance(question)
          end
          result = Finance::AskBillie.new(current_user).call(messages: params[:messages], consent: true, target: target, read_only: true, instructions: guidance[:instructions])
          result = result.merge(disclaimer: guidance[:disclaimer], notice_texts: Finance::AskBillieGlobal.notice_texts(result[:notices])).compact if Finance::AskBillieGlobal.enabled?
          render json: result
        end
      rescue Finance::AskBillie::InvalidQuestion, Ai::Error => error
        render json: {error: error.message}, status: :unprocessable_entity
      end

      private

      def user_locale = current_user.locale.presence_in(I18n.available_locales.map(&:to_s)) || I18n.default_locale

      def app_suggestions
        return {} unless Finance::AskBillieGlobal.visible_to?(current_user)
        I18n.with_locale(user_locale) { {suggestions: Finance::AskBilliePageContext.new(user: current_user, page: "insights").suggestions.pluck(:text)} }
      end
    end
  end
end
