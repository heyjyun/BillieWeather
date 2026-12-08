module Ai
  # Task capability selects one managed tier. Entitlements can narrow access.
  # Personal device routing is separate from the managed runtime.
  module Router
    Target = Data.define(:processor, :model, :tier, :revision) do
      def initialize(processor:, model:, tier: nil, revision: nil) = super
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
      def adapter = LayerConfig.adapter(self)
    end

    module_function

    # The default tier per task, from the capability registry's task routes (config/ai/capabilities.v1.json).
    # Billie Command and general conversation prefer the fast S2 tier and use S3 where S2 is not configured
    # (e.g. Development, which only provisions S3). Every tier runs under the same policy and metering.
    def tier(task)
      route = CapabilityRegistry.task(task) or return nil
      ladder = route.model_tiers
      return ladder.first if ladder.size == 1
      ladder[0...-1].find { |candidate| LayerConfig.target(candidate) } || ladder.last
    end

    # The capability-aware route for a task: S0 first where a deterministic layer exists, then the configured
    # model tiers that satisfy the requirements, bounded per request. Without requirements it is the task's
    # default route. People never choose a model or an API; this decides.
    def plan(task, requirements: nil)
      requirements ||= CapabilityRegistry::Requirements.new(task: task)
      route = CapabilityRegistry.task(task)
      targets = (route ? (route.model_tiers | route.complex_tiers) : []).to_h { |candidate| [candidate, LayerConfig.target(candidate)] }
      plan = CapabilityRegistry.plan(requirements, configured: ->(candidate) { targets[candidate].present? },
        models: targets.compact.transform_values(&:model))
      [plan, plan.tiers.map { |candidate| targets.fetch(candidate) }]
    end

    Classification = Data.define(:tier, :category)

    # `account_context` (Finance::AccountContext, ADR-009 SEM-1) is passed on only when given, so a categorizer that
    # does not take it (a test double, an older caller) is called exactly as before.
    def classification(categorizer, description:, amount:, account_type: nil, account_context: nil)
      category = if account_context
        categorizer.categorize(description, amount, account_type: account_type, account_context: account_context)
      else
        categorizer.categorize(description, amount, account_type: account_type)
      end
      Classification.new(tier: (category == Finance::Category::UNCATEGORIZED) ? "S1" : "S0", category: category)
    end

    def candidates(_user, task, requirements: nil)
      return [] unless CredentialRegistry.live_enabled?
      # Only general conversation can move to a second tier during a request (registry max_model_tiers).
      # Command interpretation has a separate two-call budget including repair.
      plan(task, requirements: requirements).last
    end

    def execution_targets(user, task, target = nil, requirements: nil)
      choices = candidates(user, task, requirements: requirements)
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

    # Why AI isn't available for this task, or nil if it is — the stable Ai::Error code Policy.check!
    # already classifies (not_configured/consent_required/blocked_by_policy/limit_reached/quota/
    # rate_limited/unavailable/...), instead of `allowed`'s plain true/false. Exists so a caller can show
    # an accurate status ("quota reached", "turned off", "temporarily unavailable") instead of a single
    # generic "not connected" message, and never suggest connecting a personal AI account for an ordinary
    # Web/Stable user — that option only exists in the Mac Dev app.
    def unavailable_reason(user, task, tools: false)
      targets = candidates(user, task).select { |target| !tools || target.definition.tools }
      return :not_configured if targets.empty?
      preference = Preference.for(user)
      reason = nil
      targets.each do |target|
        Policy.check!(user, preference, target)
        return nil
      rescue Error => error
        reason ||= error.code
      end
      reason
    end

    # Who may receive the data, for consent text: BillieWeather AI and every processor the request may
    # reach in its fallback order. Without a person, only the processors are named (as before).
    def service_name(user, task)
      names = if user
        allowed(user, task).map { |target| target.managed? ? target.definition.name : target.name }
      else
        Managed.order(task).map { |key| Managed.provider(key).name }
      end
      names = Managed.configured_order(task).map { |key| Managed.provider(key).name } if names.empty?
      user ? "#{Managed::NAME} (#{names.uniq.join(", ")})" : names.uniq.join(", ")
    end
  end
end
