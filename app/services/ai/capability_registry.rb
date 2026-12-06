module Ai
  # The versioned API-interface × model capability registry (config/ai/capabilities.v1.json) and the
  # requirement-based route planner built on it. This is the only capability source: Ai::Managed's provider
  # flags, the capability manifest in Ai::LayerConfig metadata, the Gateway's per-target preflight and the
  # Router's tier plan all read it. Interfaces (how BillieWeather talks to a provider) are kept apart from
  # models (what a model family can do) and from execution options (stream, tools, schema) chosen per request.
  #
  # Only "wired" capabilities count for routing: a model may document caching, batch or multimodal input, but
  # if the installed adapter does not send it, the registry says no. Unknown model ids are refused, never
  # assumed capable. People never pick an API or model; tasks and their requirements do.
  module CapabilityRegistry
    PATH = Rails.root.join("config/ai/capabilities.v1.json")
    TIERS = %w[S1 S2 S3].freeze
    STATUSES = %w[routed not_wired historical].freeze
    COMPLEXITIES = %i[simple standard complex].freeze
    LATENCY_RANK = {"fast" => 0, "standard" => 1, "slow" => 2}.freeze
    REQUIRED_MODEL_FIELDS = %w[family tier interface match context_input_tokens max_output_tokens input_modalities output_modalities
      function_calling structured_output streaming multi_turn reasoning embeddings context_cache batch latency_class privacy].freeze
    REQUIRED_INTERFACE_FIELDS = %w[provider name endpoint adapter status structured tools streaming multi_turn batch context_cache notes].freeze

    Interface = Data.define(:key, :provider, :name, :endpoint, :adapter, :status, :structured, :tools, :streaming, :multi_turn, :tasks, :batch, :context_cache, :notes) do
      def routed? = status == "routed"
      def wired? = adapter.present? && status != "not_wired"
      # Text streaming is supported by every wired interface that streams; a schema or tool stream only where the
      # interface streams structured output (OpenAI Responses, historical).
      def streams?(structured_or_tools) = structured_or_tools ? streaming == "structured" : streaming.present?
    end

    Model = Data.define(:family, :tier, :interface, :pattern, :examples, :context_input_tokens, :max_output_tokens, :input_modalities,
      :output_modalities, :function_calling, :structured_output, :streaming, :multi_turn, :reasoning, :embeddings, :context_cache,
      :batch, :latency_class, :privacy)

    TaskRoute = Data.define(:task, :deterministic_first, :model_tiers, :max_model_tiers, :structured, :family, :complex_tiers)

    # What one request needs. Built from the Ai::Request by default; callers may add a complexity, budgets or a
    # privacy level. Nothing here is user-selectable.
    Requirements = Data.define(:task, :tools, :structured, :stream, :input_tokens, :output_tokens, :complexity,
      :latency_budget_ms, :cost_budget_micros) do
      def initialize(task:, tools: false, structured: nil, stream: false, input_tokens: 0, output_tokens: 0, complexity: :standard,
        latency_budget_ms: nil, cost_budget_micros: nil)
        raise ArgumentError, "unknown complexity" unless COMPLEXITIES.include?(complexity)
        super
      end

      def self.for_request(request, stream: false, require_tools: false, **options)
        structured = if request.task == Tasks::CATEGORIZE then :choice
        elsif request.schema then :json
        end
        new(task: request.task, tools: require_tools || request.tools.present?, structured: structured, stream: stream,
          input_tokens: CapabilityRegistry.estimated_input_tokens(request), output_tokens: request.max_output_tokens.to_i, **options)
      end
    end

    # The route for one request: whether the deterministic layer (S0) runs first, the ordered model tiers to try
    # (bounded by max_model_tiers) and why any tier was skipped.
    Plan = Data.define(:task, :deterministic_first, :tiers, :skipped, :requirements)

    module_function

    def data
      @data ||= JSON.parse(File.read(PATH)).freeze
    end

    def reload! = (@data = @interfaces = @models = @tasks = nil)
    def version = data.fetch("version")

    def interfaces
      @interfaces ||= data.fetch("interfaces").to_h do |key, row|
        [key, Interface.new(key: key, **row.slice(*Interface.members.map(&:to_s).without("key")).transform_keys(&:to_sym)).freeze]
      end.freeze
    end

    def models
      @models ||= data.fetch("models").map do |row|
        Model.new(**row.except("match").transform_keys(&:to_sym), pattern: Regexp.new(row.fetch("match"))).freeze
      end.freeze
    end

    def tasks
      @tasks ||= data.fetch("tasks").to_h do |task, row|
        [task, TaskRoute.new(task: task, deterministic_first: row.fetch("deterministic_first"), model_tiers: row.fetch("model_tiers").freeze,
          max_model_tiers: row.fetch("max_model_tiers"), structured: row["structured"], family: row.fetch("family"),
          complex_tiers: row.fetch("complex_tiers", row.fetch("model_tiers")).freeze)]
      end.freeze
    end

    def policies = data.fetch("policies")
    def interface(key) = interfaces.fetch(key.to_s)
    def task(name) = tasks[name.to_s]

    # The wired interface BillieWeather uses for a managed provider key (routed first, then historical).
    def interface_for_provider(provider)
      candidates = interfaces.values.select { |row| row.provider == provider.to_s && row.wired? }
      candidates.find(&:routed?) || candidates.first || raise(KeyError, "no wired interface for #{provider}")
    end

    # The model family for a provider model id, or nil (never assumed capable).
    def model(model_id, provider: nil)
      id = model_id.to_s
      return nil if id.empty?
      models.find do |row|
        row.pattern.match?(id) && (provider.nil? || interface(row.interface).provider == provider.to_s)
      end
    end

    # Interface + model preflight for one target. [true, nil] or [false, reason]. Runs before any reservation or
    # transport, so an incompatible combination never reaches a provider.
    def check(provider:, model:, request:, stream:, require_tools:)
      api = interface_for_provider(provider)
      tools = require_tools || request.tools.present?
      return [false, :interface_not_routed] if api.status == "not_wired"
      return [false, :tools] if tools && !api.tools
      return [false, :structured_output] if request.schema && !api.structured
      return [false, :streaming] if stream && !api.streams?(request.schema || request.tools.present?)
      return [false, :task] if api.tasks && !api.tasks.include?(request.task)
      return [true, nil] if api.status == "historical" # no model registry for retired providers
      family = self.model(model, provider: provider)
      return [false, :unknown_model] unless family && family.interface == api.key
      return [false, :tools] if tools && !family.function_calling
      # Categorization sends its allowed-category schema to a constrained-choice family (Requirements.for_request and
      # tier_refusal already treat it as :choice); every other schema needs a json_schema family.
      if request.schema
        wanted = (request.task == Tasks::CATEGORIZE) ? "choice" : "json_schema"
        return [false, :structured_output] unless family.structured_output == wanted
      end
      return [false, :streaming] if stream && !family.streaming
      return [false, :context] if estimated_input_tokens(request) > family.context_input_tokens
      return [false, :output] if family.max_output_tokens.positive? && request.max_output_tokens.to_i > family.max_output_tokens
      [true, nil]
    end

    def supports?(**options) = check(**options).first

    # Serialized text length / 4 is a deliberately low token estimate: the preflight refuses only requests that
    # certainly exceed a model's documented context; admission (UsageMeter) still uses the adapter's estimate.
    def estimated_input_tokens(request) = request.texts.sum { |text| text.to_s.bytesize } / 4

    # The ordered model tiers for a request. `configured` answers whether a tier has a live target. With default
    # requirements this reproduces the historical routing exactly (contract-tested): categorize S1; insights S2;
    # advanced insights, chat and agent S3; command the first configured of S2, S3; conversation S2 then S3.
    def plan(requirements, configured: ->(tier) { LayerConfig.target(tier).present? }, models: {})
      route = task(requirements.task)
      return Plan.new(task: requirements.task, deterministic_first: false, tiers: [], skipped: {}, requirements: requirements) unless route
      skipped = {}
      ladder = (requirements.complexity == :complex) ? route.complex_tiers : route.model_tiers
      tiers = ladder.select do |tier|
        next true if configured.call(tier)
        skipped[tier] = :not_configured
        false
      end
      tiers = tiers.select do |tier|
        reason = tier_refusal(tier, requirements, route, models[tier])
        skipped[tier] = reason if reason
        reason.nil?
      end
      if requirements.latency_budget_ms
        # Prefer a faster class within budget; never drop a tier only for latency (correctness first).
        tiers = tiers.each_with_index.sort_by do |tier, index|
          slow = (observed_p95(tier)&.>(requirements.latency_budget_ms)) ? 1 : 0
          [slow, index]
        end.map(&:first)
      end
      dropped = tiers.drop(route.max_model_tiers)
      dropped.each { |tier| skipped[tier] = :attempt_bound }
      Plan.new(task: requirements.task, deterministic_first: route.deterministic_first, tiers: tiers.first(route.max_model_tiers).freeze,
        skipped: skipped.freeze, requirements: requirements)
    end

    # Why a configured tier cannot serve these requirements, or nil.
    def tier_refusal(tier, requirements, route, model_id)
      family = models.find { |row| row.tier == tier && (model_id.nil? || row.pattern.match?(model_id)) }
      return :unknown_model unless family
      return :tools if requirements.tools && !family.function_calling
      wanted = requirements.structured || route.structured&.to_sym
      return :structured_output if wanted == :choice && family.structured_output != "choice"
      return :structured_output if wanted == :json && family.structured_output != "json_schema"
      return :streaming if requirements.stream && (!family.streaming || requirements.tools || requirements.structured)
      return :context if requirements.input_tokens > family.context_input_tokens
      if requirements.cost_budget_micros && model_id
        provider = interface(family.interface).provider
        cost = estimated_max_cost_micros(provider, model_id, requirements.input_tokens, requirements.output_tokens)
        return :over_budget if cost.nil? || cost > requirements.cost_budget_micros
      end
      nil
    end

    # Registry price (no database read) for a request's maximum token use; nil when the model is unpriced.
    def estimated_max_cost_micros(provider, model_id, input_tokens, output_tokens)
      entry = PricingRegistry.entry(provider, model_id) or return nil
      ((input_tokens * entry.input) + (output_tokens * entry.output) + 999_999) / 1_000_000
    end

    # Aggregate observed latency for a tier in this runtime environment (no per-person data), or nil.
    def observed_latency(tier, days: 30)
      scope = UsageEvent.where(intelligence_layer: tier, runtime_environment: LayerConfig.environment, status: "ok")
        .where("provider_attempts > 0").since(days.days.ago)
      row = scope.pick(Arel.sql("COUNT(*)"), Arel.sql("PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY duration_ms)"),
        Arel.sql("PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY duration_ms)"))
      return nil unless row && row[0].to_i.positive?
      {requests: row[0].to_i, p50_ms: row[1]&.round, p95_ms: row[2]&.round}
    rescue ActiveRecord::ActiveRecordError
      nil
    end

    def observed_p95(tier) = observed_latency(tier)&.dig(:p95_ms)

    # The manifest published in Ai::LayerConfig metadata. Keeps the historical keys; adds the registry version.
    def manifest(provider)
      api = interface_for_provider(provider)
      {version: version, interface: api.adapter, api: api.key, endpoint: api.endpoint, status: api.status,
       input: ["text"], output: (api.structured == "choice") ? ["choice"] : ["text", "json"],
       structured: api.structured&.to_sym, tools: api.tools, text_streaming: api.streaming.present?,
       application_managed_context: api.multi_turn != "server_state", embeddings: false, explicit_context_cache: api.context_cache,
       batch: api.batch}
    end

    # Contract: every problem with the registry file. Empty means valid.
    def problems
      list = []
      list << "version must be baie-capabilities/<n>" unless version.to_s.match?(%r{\Abaie-capabilities/\d+\z})
      interfaces.each do |key, api|
        raw = data.dig("interfaces", key)
        missing = REQUIRED_INTERFACE_FIELDS - raw.keys
        list << "interface #{key} missing #{missing.join(", ")}" if missing.any?
        list << "interface #{key} has unknown status #{api.status}" unless STATUSES.include?(api.status)
        list << "interface #{key} provider is not a managed provider" unless Managed.provider?(api.provider)
        if api.adapter
          begin
            "Ai::Adapters::#{api.adapter}".constantize
          rescue NameError
            list << "interface #{key} names a missing adapter #{api.adapter}"
          end
        end
        list << "interface #{key} is routed without an adapter" if api.routed? && api.adapter.nil?
        list << "interface #{key} is not wired but names an adapter" if api.status == "not_wired" && api.adapter
      end
      data.fetch("models").each do |raw|
        missing = REQUIRED_MODEL_FIELDS - raw.keys
        list << "model #{raw["family"]} missing #{missing.join(", ")}" if missing.any?
      end
      models.each do |row|
        list << "model #{row.family} has unknown tier" unless TIERS.include?(row.tier)
        list << "model #{row.family} uses unknown interface #{row.interface}" unless interfaces.key?(row.interface)
        list << "model #{row.family} must use a routed interface" unless interfaces[row.interface]&.routed?
        list << "model #{row.family} is not a LayerConfig family of #{row.tier}" unless LayerConfig.definition(row.tier).last.include?(row.family)
        list << "model #{row.family} has unknown latency class" unless LATENCY_RANK.key?(row.latency_class)
        wired = row.input_modalities.fetch("wired")
        list << "model #{row.family} wires a modality it does not document" unless (wired - row.input_modalities.fetch("documented")).empty?
        %w[context_cache batch].each do |field|
          value = row.public_send(field)
          list << "model #{row.family} wires #{field} it does not document" if value["wired"] && !value["documented"]
        end
        examples = Array(row.examples)
        list << "model #{row.family} has no example ids" if examples.empty?
        examples.each do |id|
          list << "model #{row.family} example #{id} does not match its own pattern" unless row.pattern.match?(id)
          list << "model #{row.family} example #{id} resolves to #{model(id)&.family}" unless model(id) == row
          list << "model #{row.family} example #{id} is not a valid #{row.tier} model id" unless LayerConfig.valid_model?(row.tier, row.family, id)
          list << "model #{row.family} example #{id} has no registry price" unless PricingRegistry.known?(interface(row.interface).provider, id)
        end
      end
      LayerConfig::MODELS.each do |family, id|
        list << "LayerConfig default #{id} (#{family}) has no registry model" unless model(id)&.family == family
      end
      tasks.each_value do |route|
        list << "task #{route.task} is not an Ai::Tasks value" unless Tasks::ALL.include?(route.task)
        list << "task #{route.task} has no model tiers" if route.model_tiers.empty?
        list << "task #{route.task} names an unknown tier" unless (route.model_tiers + route.complex_tiers - TIERS).empty?
        list << "task #{route.task} has an invalid attempt bound" unless route.max_model_tiers.is_a?(Integer) && route.max_model_tiers.between?(1, route.model_tiers.size)
        list << "task #{route.task} complex tiers must come from its ladder" unless (route.complex_tiers - route.model_tiers).empty?
      end
      (Tasks::ALL - tasks.keys).each { |name| list << "Ai::Tasks #{name} has no registry route" }
      fallback = policies.fetch("fallback_on")
      list << "fallback must never include a quota or policy refusal" if (fallback & policies.fetch("never_fallback_on")).any?
      list << "fallback must not include quota or rate_limited" if (fallback & %w[quota rate_limited limit_reached]).any?
      list
    end
  end
end
