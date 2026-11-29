module Ai
  # Everything the Settings AI sections show for one person (Web; the apps read the same data from
  # ClientApi::V1::AiController). Never includes a secret.
  class SettingsView
    attr_reader :user, :preference, :subscription, :plan

    def initialize(user)
      @user = user
      Plan.ensure_defaults!
      @preference = Preference.for(user)
      @subscription = Subscription.for(user)
      @plan = @subscription.effective_plan
    end

    def connections = @connections ||= user.ai_connections.order(:created_at, :id).to_a
    def active_connections = connections.reject(&:revoked?)
    def catalog = ProviderCatalog::ALL.reject { |definition| definition.family == :managed }
    def managed_available? = Managed.configured?
    def plans = Plan.ordered.to_a
    def month_usage = @month_usage ||= Limits.month_usage(user)
    def managed_usage = @managed_usage ||= Entitlements.period_usage(user)
    def recent_events = user.ai_usage_events.settled.newest_first.limit(12).to_a
    def billing = Billing.provider
    def capabilities = Tools::CAPABILITIES
    def private_endpoints_allowed? = EndpointGuard.private_allowed?

    def connections_for(definition) = connections.select { |connection| connection.provider == definition.key }

    # [label, value] options for "which provider" selects: BillieWeather AI and each usable connection.
    def target_options
      [[ProviderCatalog.fetch("billieweather").name, Preference::MANAGED]] + active_connections.map { |connection| [connection.display_name, connection.id.to_s] }
    end

    def selectable_targets = target_options + [[I18n.t("billie.ai.settings.routing_disabled"), Preference::DISABLED]]

    def target_label(value)
      return ProviderCatalog.fetch("billieweather").name if value.to_s == Preference::MANAGED
      connections.find { |connection| connection.id.to_s == value.to_s }&.display_name
    end

    def money(micros) = format("$%.4f", micros.to_i / 1_000_000.0)
  end
end
