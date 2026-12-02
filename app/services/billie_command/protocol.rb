require "securerandom"

module BillieCommand
  # Wire contracts of billie-command/1.0 (docs/architecture/billie-command.md §Protocol).
  #
  # Request (client → server). Identity, tenant, permissions, date and time zone are NEVER read from it:
  #   {request_id: uuid, schema_version: "1.0", input: String(1..500), locale:, client: "web"|"desktop",
  #    context: {current_page: String, conversation_id: uuid (optional)}, client_plan: <optional nlae/1 plan from the browser's local parser>}
  #
  # Plan (System 1 / System 2 → server, untrusted until Validator admits it):
  #   {schema_version: "1.0", kind: "plan"|"clarification"|"unsupported",
  #    steps: [{intent:, type:, parameters: {name => String|Array}, missing_fields: [], ambiguities: []}],
  #    question: String (clarification), reason: String (unsupported)}
  module Protocol
    class Invalid < StandardError
      attr_reader :code

      def initialize(code, message = code)
        @code = code
        super(message)
      end
    end

    UUID = /\A\h{8}-\h{4}-\h{4}-\h{4}-\h{12}\z/
    CLIENTS = %w[web desktop].freeze
    MAX_INPUT = 500
    MAX_STEPS = 5
    KINDS = %w[plan clarification unsupported].freeze

    Request = Data.define(:request_id, :input, :normalized, :locale, :client, :current_page, :client_plan, :conversation_id)

    module_function

    def parse_request(body)
      raise Invalid, "malformed" unless body.is_a?(Hash)
      raise Invalid, "schema_version" unless body["schema_version"].to_s == Registry::SCHEMA_VERSION
      request_id = body["request_id"].to_s
      raise Invalid, "request_id" unless UUID.match?(request_id)
      input = body["input"]
      raise Invalid, "input" unless input.is_a?(String)
      normalized = Normalizer.call(input)
      raise Invalid, "input" if normalized.empty? || normalized.length > MAX_INPUT
      client = body["client"].to_s.presence || "web"
      raise Invalid, "client" unless CLIENTS.include?(client)
      locale = body["locale"].to_s
      locale = nil unless I18n.available_locales.map(&:to_s).include?(locale)
      page = body.dig("context", "current_page").to_s.first(40).presence
      page = nil unless page.nil? || /\A[a-z_]+\z/.match?(page)
      plan = body["client_plan"].is_a?(Hash) ? body["client_plan"] : nil
      # Optional: groups requests into one conversation so follow-ups can use what was established (a key within the
      # signed-in person's own turns only; never trusted for identity).
      conversation = body.dig("context", "conversation_id").to_s.downcase
      conversation = nil unless UUID.match?(conversation)
      Request.new(request_id: request_id.downcase, input: input, normalized: normalized, locale: locale, client: client, current_page: page, client_plan: plan,
        conversation_id: conversation)
    end

    # Structural check of an untrusted plan. Returns a plain, string-keyed copy limited to known keys.
    # Semantic checks (registry, parameter values, entities) belong to Execution::Validator.
    def sanitize_plan(raw)
      raise Invalid, "malformed_plan" unless raw.is_a?(Hash)
      kind = raw["kind"].to_s
      raise Invalid, "malformed_plan" unless KINDS.include?(kind)
      steps = raw["steps"]
      steps = [] if steps.nil? && kind != "plan"
      raise Invalid, "malformed_plan" unless steps.is_a?(Array) && steps.size <= MAX_STEPS
      raise Invalid, "malformed_plan" if kind == "plan" && steps.empty?
      {
        "schema_version" => Registry::SCHEMA_VERSION,
        "kind" => kind,
        "steps" => steps.map { |step| sanitize_step(step) },
        "question" => text(raw["question"], 300),
        "reason" => text(raw["reason"], 300)
      }.compact
    end

    def sanitize_step(step)
      raise Invalid, "malformed_plan" unless step.is_a?(Hash)
      intent = step["intent"].to_s
      parameters = step["parameters"].is_a?(Hash) ? step["parameters"] : {}
      raise Invalid, "malformed_plan" if parameters.size > 20
      {
        "intent" => intent.first(48),
        "parameters" => parameters.to_h { |key, value| [key.to_s.first(40), scalar(value)] }.compact,
        "missing_fields" => Array(step["missing_fields"]).first(10).map { |v| v.to_s.first(40) },
        "ambiguities" => Array(step["ambiguities"]).first(10).map { |v| v.to_s.first(120) }
      }
    end

    # Values are strings, or (for batch items) arrays of string maps. Anything else is dropped.
    def scalar(value, depth = 0)
      case value
      when String then value.first(300)
      when Numeric then value.to_s
      when true, false then value.to_s
      when Array
        return nil if depth > 0
        value.first(25).map { |item| item.is_a?(Hash) ? item.to_h { |k, v| [k.to_s.first(40), scalar(v, depth + 1)] }.compact : scalar(item, depth + 1) }.compact
      end
    end

    def text(value, max) = value.is_a?(String) ? value.first(max).presence : nil

    def new_id = SecureRandom.uuid
  end
end
