module Ai
  # Decides which BillieWeather AI provider runs a request. Public surfaces use managed providers only
  # (docs/architecture/ai-architecture-v2.md §3–§4): the order is the internal registry's (Ai::Managed),
  # optionally led by the provider an administrator routed the task to in the person's plan. A
  # person's own connections (legacy `ai_connections` rows) and the routing they once chose
  # (`ai_preferences` default/task overrides/fallbacks/automatic selection) are never read here.
  module Router
    Target = Data.define(:processor, :model) do
      def kind = :managed
      def managed? = true
      def local? = false
      def connection = nil
      def route = "managed"
      # The provider that processes the request (usage events, cost, routing key).
      def provider = processor
      def definition = Managed.provider(processor)
      def same_connection?(other) = other.is_a?(Target) && self == other
      # BillieWeather AI names its inference processor, so consent and error text say where data goes.
      def name = "#{Managed::NAME} (#{definition.name})"
      def adapter = Managed.adapter(model: model, provider: processor)
    end

    module_function

    # Every managed target for a task, primary first; empty when BillieWeather AI is not configured.
    def candidates(user, task)
      plan = Subscription.for(user).effective_plan
      order = Managed.order(task)
      preferred = plan.preferred_provider(task)
      order = [preferred] + (order - [preferred]) if preferred && order.include?(preferred)
      order.map { |key| Target.new(processor: key, model: plan.model_for(task, provider: key)) }
    end

    # The first target that policy allows, without calling anything (for "is AI available?").
    def first_allowed(user, task, tools: false)
      allowed(user, task, tools: tools).first
    end

    def allowed(user, task, tools: false)
      preference = Preference.for(user)
      candidates(user, task).select do |target|
        next false if tools && !target.definition.tools
        Policy.check!(user, preference, target)
        true
      rescue Error
        false
      end
    end

    def available?(user, task, **options) = first_allowed(user, task, **options).present?

    # Who may receive the data, for consent text: BillieWeather AI and every processor the request may
    # reach in its fallback order. Without a person, only the processors are named (as before).
    def service_name(user, task)
      names = user ? allowed(user, task).map { |target| target.definition.name } : Managed.order(task).map { |key| Managed.provider(key).name }
      names = [Managed.provider("openai").name] if names.empty?
      user ? "#{Managed::NAME} (#{names.uniq.join(", ")})" : names.uniq.join(", ")
    end
  end
end
