module Ai
  # Everything the website's BillieWeather AI settings show for one person (the apps read the same
  # data from ClientApi::V1::AiController). Never includes a credential, a provider catalog or a
  # person's own connections.
  class SettingsView
    attr_reader :user, :preference, :subscription, :plan

    def initialize(user)
      @user = user
      Plan.ensure_defaults!
      @preference = Preference.for(user)
      @subscription = Subscription.for(user)
      @plan = @subscription.effective_plan
    end

    def name = Managed::NAME
    def managed_available? = Managed.configured?
    def plans = Plan.ordered.to_a
    def month_usage = @month_usage ||= Limits.month_usage(user)
    def managed_usage = @managed_usage ||= Entitlements.period_usage(user)
    def recent_events = user.ai_usage_events.settled.newest_first.limit(12).to_a
    def billing = Billing.provider
    def capabilities = Tools::CAPABILITIES

    # Who answered, for the activity log: BillieWeather AI and its processor (older rows name a
    # person's own provider from the retired AI Connections).
    def event_provider(event)
      if event.route == "managed"
        Managed.provider?(event.provider) ? "#{name} (#{Managed.provider(event.provider).name})" : name
      else
        ProviderCatalog.key?(event.provider) ? ProviderCatalog.fetch(event.provider).name : event.provider
      end
    end

    def money(micros) = format("$%.4f", micros.to_i / 1_000_000.0)
  end
end
