module ClientApi
  module V1
    # Read-only AI status for the apps' Settings: the same data as the website's AI sections. Never
    # returns a credential; connections are managed on the website.
    class AiController < BaseController
      before_action :authenticate_client!

      rate_limit to: 30, within: 1.minute, only: :ask, by: -> { current_user.id },
        with: -> { render json: {error: "rate_limited"}, status: :too_many_requests }

      def show
        view = Ai::SettingsView.new(current_user)
        preference = view.preference
        target = Ai::Router.first_allowed(current_user, Ai::Tasks::AGENT, tools: true)
        render json: {
          conversation: (target && {provider: target.name, route_key: Finance::AskBillie.routing_key(target)}),
          managed: {name: Ai::ProviderCatalog.fetch("billieweather").name, configured: view.managed_available?, plan: view.plan.key,
                    plan_name: view.plan.name, renewal: view.subscription.renewal_state, usage: view.managed_usage.except(:since),
                    billing_enabled: view.billing.charges_enabled?},
          providers: Ai::ProviderCatalog::ALL.map do |definition|
            {key: definition.key, name: definition.name, family: definition.family, availability: definition.availability,
             connectable: definition.connectable?, capabilities: definition.capability_list, alternative: definition.alternative}.compact
          end,
          connections: view.connections.map(&:as_public_json),
          preferences: {default_target: preference.target_for("default"), task_overrides: preference.task_overrides, fallbacks: preference.fallback_targets.map(&:to_s),
                        managed_ai_enabled: preference.managed_ai_enabled, local_only: preference.local_only, agent_read_only: preference.agent_read_only, allow_cloud: preference.allow_cloud,
                        automatic_selection: preference.automatic_selection, monthly_token_limit: preference.monthly_token_limit,
                        monthly_spend_limit_micros: preference.monthly_spend_limit_micros},
          usage: view.month_usage
        }
      end

      def ask
        return render json: {error: "consent_required"}, status: :unprocessable_entity unless params[:consent] == true
        return render json: {error: "too_large"}, status: :content_too_large if request.raw_post.bytesize > 96.kilobytes
        target = Ai::Router.first_allowed(current_user, Ai::Tasks::AGENT, tools: true)
        unless target && params[:route_key] == Finance::AskBillie.routing_key(target)
          return render json: {error: "route_changed"}, status: :conflict
        end
        I18n.with_locale(current_user.locale.presence_in(I18n.available_locales.map(&:to_s)) || I18n.default_locale) do
          render json: Finance::AskBillie.new(current_user).call(messages: params[:messages], consent: true, target: target, read_only: true)
        end
      rescue Finance::AskBillie::InvalidQuestion, Ai::Error => error
        render json: {error: error.message}, status: :unprocessable_entity
      end
    end
  end
end
