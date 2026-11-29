module ClientApi
  module V1
    # Read-only AI status for the apps' Settings: the same data as the website's AI sections. Never
    # returns a credential; connections are managed on the website.
    class AiController < BaseController
      before_action :authenticate_client!

      def show
        view = Ai::SettingsView.new(current_user)
        preference = view.preference
        render json: {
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
    end
  end
end
