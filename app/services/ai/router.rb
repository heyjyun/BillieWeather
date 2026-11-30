module Ai
  # Decides which provider may run a request, from the person's own preferences only.
  #
  # Order: the task override, else the default (BillieWeather AI when nothing is chosen), then the
  # fallbacks the person listed, in their order. Nothing else is ever tried: a person who chose their
  # own provider is never moved to BillieWeather AI (or to any other provider) unless they listed it
  # as a fallback. With automatic selection, local models among those approved targets go first
  # (cost-efficient execution hierarchy, docs/architecture/ai-runtime.md §7).
  module Router
    Target = Data.define(:kind, :connection, :model) do
      def managed? = kind == :managed
      def local? = !managed? && connection.local?
      def route = managed? ? "managed" : (local? ? "local" : "own")
      def provider = managed? ? "billieweather" : connection.provider
      def definition = ProviderCatalog.fetch(provider)
      def same_connection?(other)
        self == other && connection&.updated_at == other.connection&.updated_at
      end
      # BillieWeather AI names its inference processor, so consent and error text say where data goes.
      def name = managed? ? "#{ProviderCatalog.fetch("billieweather").name} (OpenAI)" : connection.display_name
      def adapter = managed? ? Managed.adapter(model: model) : connection.adapter(model: model)
    end

    module_function

    # All approved targets for a task, primary first. Raises Ai::Error when the primary is unusable
    # and no approved fallback exists.
    def candidates(user, task)
      preference = Preference.for(user)
      primary = preference.target_for(task)
      return [] if primary == Preference::DISABLED
      chosen = ([primary] + preference.fallback_targets).uniq
      # AI Connections off (Settings › Features & Sidebar): the person's own connections are kept but
      # never used. Nothing takes their place except BillieWeather AI where it was chosen or listed as
      # a fallback, so no request is moved to a provider the person did not pick.
      chosen = chosen.reject { |entry| entry.is_a?(Integer) } unless preference.custom_connections_enabled?
      targets = chosen.filter_map { |entry| build(user, preference, entry, task: task, primary: entry == primary) }
      targets = targets.sort_by.with_index { |target, index| [target.local? ? 0 : 1, index] } if preference.automatic_selection
      targets
    end

    # The first target that policy allows, without calling anything (for "is AI available?").
    def first_allowed(user, task, tools: false)
      preference = Preference.for(user)
      candidates(user, task).find do |target|
        next false if tools && !target.definition.tools
        Policy.check!(user, preference, target)
        true
      rescue Error
        false
      end
    end

    def available?(user, task, **options) = first_allowed(user, task, **options).present?

    # Who receives the data, for consent text. BillieWeather AI names its inference provider.
    def service_name(user, task)
      return "OpenAI" if user.nil?
      (first_allowed(user, task) || Target.new(kind: :managed, connection: nil, model: nil)).name
    end

    def build(user, preference, entry, task:, primary:)
      if entry == Preference::MANAGED
        plan = Subscription.for(user).effective_plan
        model = (preference.default_model.present? && Array(plan.allowed_models).include?(preference.default_model)) ? preference.default_model : plan.model_for(task)
        Target.new(kind: :managed, connection: nil, model: model)
      else
        connection = user.ai_connections.find_by(id: entry)
        return nil unless connection
        model = (primary && preference.default_model.present? && entry == preference.default_connection_id) ? preference.default_model : connection.effective_model
        Target.new(kind: :connection, connection: connection, model: model)
      end
    end
  end
end
