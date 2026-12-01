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

    # Tier describes the capability a task requires. Operators configure the tier model; plans constrain access.
    TIERS = {Tasks::CATEGORIZE => "S1", Tasks::INSIGHTS => "S2", Tasks::ADVANCED_INSIGHTS => "S3", Tasks::CHAT => "S3", Tasks::AGENT => "S3", Tasks::COMMAND => "S2"}.freeze
    # Billie Command prefers the fast S2 tier and uses S3 (Ask Billie's tier) where S2 is not configured,
    # e.g. Development, which only provisions S3. Both are managed tiers under the same policy and metering.
    def tier(task)
      return (LayerConfig.target("S2") ? "S2" : "S3") if task == Tasks::COMMAND
      TIERS.fetch(task, nil)
    end

    Classification = Data.define(:tier, :category)

    def classification(categorizer, description:, amount:, account_type: nil)
      category = categorizer.categorize(description, amount, account_type: account_type)
      Classification.new(tier: (category == Finance::Category::UNCATEGORIZED) ? "S1" : "S0", category: category)
    end

    def candidates(_user, task)
      return [] unless CredentialRegistry.live_enabled?
      [LayerConfig.target(tier(task))].compact
    end

    def execution_targets(user, task, target = nil)
      choices = candidates(user, task)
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
