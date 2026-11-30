module Ai
  # Decides which BillieWeather AI provider runs a request. Public surfaces use managed providers only
  # (docs/architecture/ai-architecture-v2.md §3–§4): the order is the internal registry's (Ai::Managed),
  # optionally led by the provider an administrator routed the task to in the person's plan. A
  # person's own connections (legacy `ai_connections` rows) and the routing they once chose
  # (`ai_preferences` default/task overrides/fallbacks/automatic selection) are never read here.
  module Router
    Target = Data.define(:processor, :model, :tier) do
      def initialize(processor:, model:, tier: nil) = super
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
      def adapter = Managed.adapter(model: model, provider: processor, tier: tier)
    end

    module_function

    # Tier describes the capability a task requires. Model and provider remain plan-controlled.
    TIERS = {Tasks::CATEGORIZE => "S1", Tasks::INSIGHTS => "S2", Tasks::ADVANCED_INSIGHTS => "S3", Tasks::CHAT => "S3", Tasks::AGENT => "S3"}.freeze
    def tier(task) = TIERS.fetch(task, nil)

    Classification = Data.define(:tier, :category)

    def classification(categorizer, description:, amount:, account_type: nil)
      category = categorizer.categorize(description, amount, account_type: account_type)
      Classification.new(tier: category == Finance::Category::UNCATEGORIZED ? "S1" : "S0", category: category)
    end

    # Every managed target for a task, primary first; empty when BillieWeather AI is not configured.
    def candidates(user, task)
      return [] unless CredentialRegistry.live_enabled?
      plan = Subscription.for(user).effective_plan
      order = Managed.configured_order(task)
      preferred = plan.preferred_provider(task)
      return [] if preferred && !order.include?(preferred)
      order = [preferred] + (order - [preferred]) if preferred
      fallback = Managed.fallback_authorized?
      order = order.first(1) unless fallback
      order.select { |key| Managed.provider_configured?(key, tier(task)) }.flat_map do |key|
        model = plan.model_for(task, provider: key)
        models = [model]
        if fallback && key == "gemini" && task == Tasks::CATEGORIZE && model == "gemini-decision-1"
          models << ENV["BILLIE_AI_GEMINI_S1_FALLBACK_MODEL"].presence
        end
        models.compact.uniq.map { |id| Target.new(processor: key, model: id, tier: tier(task)) }
      end
    end

    # Only the explicit Dev verification controller may supply a personal target.
    # Ordinary product traffic and background work always start with managed candidates.
    def execution_targets(user, task, target = nil)
      choices = if target.is_a?(CredentialRegistry::DevelopmentTarget)
        Array(CredentialRegistry.override(user, task))
      else
        candidates(user, task)
      end
      target ? choices.select { |candidate| candidate.same_connection?(target) } : choices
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
      names = user ? allowed(user, task).map { |target| target.managed? ? target.definition.name : target.name } : Managed.order(task).map { |key| Managed.provider(key).name }
      names = [Managed.provider("openai").name] if names.empty?
      user ? "#{Managed::NAME} (#{names.uniq.join(", ")})" : names.uniq.join(", ")
    end
  end
end
