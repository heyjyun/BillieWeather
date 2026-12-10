module BillieCommand
  module SystemTwo
    # System 2 adapter: one structured-output call through Ai::Gateway (the same managed providers,
    # routing, permission policy, privacy refusals, circuit breaker, timeouts and usage metering as Ask
    # Billie; task Ai::Tasks::COMMAND → tier S2). Never more than two provider calls per command: the
    # first answer, plus at most one bounded repair when it is malformed or names a command that was not
    # offered. Malformed output never leaves this class.
    class Interpreter
      Result = Data.define(:plan, :provider, :model, :prompt_version, :input_tokens, :output_tokens, :cost_micros, :cost_kind, :usage_event_ids, :repaired, :cached)

      MAX_OUTPUT_TOKENS = 900
      TIMEOUT = 60
      # Wall-clock budget for the whole interpretation, repair call included (Ai::Deadline): the second call gets only
      # what the first one left, so a command never waits 2 x TIMEOUT plus retries.
      WALL_CLOCK_BUDGET = 75
      CACHE_TTL = 2.minutes

      def initialize(user:, context:)
        @user = user
        @context = context
      end

      def interpret(input, cancel: nil, cache: true)
        compiled = PromptCompiler.compile(input: input, context: @context, user: @user)
        cache_key = cache_key_for(compiled) if cache
        if cache && (cached = Rails.cache.read(cache_key))
          return Result.new(**cached.symbolize_keys.merge(cached: true, input_tokens: 0, output_tokens: 0, cost_micros: 0, cost_kind: "none", usage_event_ids: []))
        end
        usage_ids = []
        response = plan = nil
        repaired = false
        Ai::Deadline.with(WALL_CLOCK_BUDGET) do
          response = call(compiled, compiled.message, usage_ids, cancel)
          plan, problem = parse(response.response, compiled)
          if problem
            repaired = true
            retry_compiled = (problem == :not_offered) ? PromptCompiler.compile(input: input, context: @context, user: @user, full: true) : compiled
            note = "Your previous answer was rejected (#{problem}). Answer again following the schema and using only the listed commands."
            response = call(retry_compiled, JSON.generate(JSON.parse(retry_compiled.message).merge("note" => note)), usage_ids, cancel)
            plan, problem = parse(response.response, retry_compiled)
            raise Ai::Error, :invalid_result if problem
          end
        end
        usage = Ai::TaskUsage.summary(@user, usage_ids, token_breakdown: true)
        result = Result.new(plan: plan, provider: response.target.processor, model: response.response.model.presence || response.target.model,
          prompt_version: PromptCompiler::VERSION, input_tokens: usage[:input_tokens], output_tokens: usage[:output_tokens],
          cost_micros: usage[:cost_micros], cost_kind: usage[:cost_kind], usage_event_ids: usage_ids, repaired: repaired, cached: false)
        # Short-lived and per person, keyed by date and context: never reused across people or days.
        Rails.cache.write(cache_key, {plan: plan, provider: result.provider, model: result.model, prompt_version: result.prompt_version, repaired: repaired}, expires_in: CACHE_TTL) if cache
        result
      end

      private

      def call(compiled, message, usage_ids, cancel)
        request = Ai::Request.new(task: Ai::Tasks::COMMAND, instructions: compiled.instructions, messages: [{role: "user", content: message}],
          schema: PromptCompiler::SCHEMA, max_output_tokens: MAX_OUTPUT_TOKENS, timeout: TIMEOUT)
        result = Ai::Current.set(purpose: :billie_command) { Ai::Gateway.complete(user: @user, request: request, cancel: cancel) }
        usage_ids.concat(result.usage_event_ids)
        result
      rescue Ai::Error => error
        usage_ids.concat(Array(error.respond_to?(:usage_event_ids) ? error.usage_event_ids : []))
        raise
      end

      # [plan, nil] or [nil, problem]
      def parse(response, compiled)
        raw = response.json
        steps = Array(raw["steps"]).map do |step|
          next step unless step.is_a?(Hash)
          parameters = pairs(step["parameters"])
          items = Array(step["items"]).map { |item| pairs(item) }.reject(&:empty?)
          parameters["items"] = items if items.any?
          {"intent" => step["intent"], "parameters" => parameters, "missing_fields" => step["missing_fields"], "ambiguities" => step["ambiguities"]}
        end
        plan = Protocol.sanitize_plan({"kind" => raw["kind"], "steps" => steps, "question" => raw["question"].presence, "reason" => raw["reason"].presence})
        offered = plan["steps"].all? { |step| compiled.command_ids.include?(step["intent"]) }
        return [nil, :not_offered] unless offered
        [plan, nil]
      rescue Ai::Error, Protocol::Invalid, TypeError, NoMethodError
        [nil, :malformed]
      end

      def pairs(list)
        Array(list).each_with_object({}) do |pair, out|
          next unless pair.is_a?(Hash) && pair["name"].is_a?(String) && pair["value"].is_a?(String)
          next if pair["value"].strip.empty?
          out[pair["name"]] = pair["value"]
        end
      end

      def cache_key_for(compiled)
        digest = OpenSSL::HMAC.hexdigest("SHA256", Rails.application.secret_key_base,
          [@user.id, compiled.instructions, compiled.message, @context.account_refs.transform_values(&:id)].to_json)
        "billie_command/s2/#{digest}"
      end
    end
  end
end
