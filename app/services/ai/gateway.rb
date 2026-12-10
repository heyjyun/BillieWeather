module Ai
  # The single entry point for every AI request in BillieWeather. Routes to BillieWeather AI's managed
  # providers (Router, Ai::Managed), enforces permissions, limits and entitlements (Policy), refuses
  # credential-like or account-number-like content (Finance::ProviderPrivacy), runs the adapter,
  # and records every attempt (UsageMeter). The next provider in the internal fallback order is tried
  # only when one is refused before sending or fails transiently (unavailable, timeout, rate limit,
  # quota) before any output.
  module Gateway
    Result = Data.define(:response, :target, :usage_event_ids) do
      def text = response.text
      def provider_name = target.name
    end

    module_function

    # requirements: optional Ai::CapabilityRegistry::Requirements (complexity, latency or cost budget). Without
    # them the task's default registry route is used. Each target is preflighted against the registry's
    # interface × model capabilities before reservation, so an incompatible combination never sends.
    def complete(user:, request:, cancel: nil, target: nil, require_tools: false, authorize: nil, requirements: nil, &on_delta)
      request_started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
      first_delta_ms = nil
      completed = false
      raise Error, :sensitive_content if request.texts.any? { |text| Finance::ProviderPrivacy.sensitive?(text.to_s) } || LayerConfig.credential_in?(request.texts)
      targets = Router.execution_targets(user, request.task, target, requirements: requirements)
      if targets.empty?
        # Configured tiers exist but none satisfies the stated requirements: a capability refusal, not an outage.
        raise Error, :unsupported if requirements && Router.execution_targets(user, request.task, target).any?
        raise Error, :not_configured
      end
      last_error = nil
      usage_event_ids = []
      targets.each_with_index do |target, index|
        begin
          raise Error, :unavailable if Rails.cache.read(circuit_key(target))
          definition = target.definition
          raise Error, :unsupported unless definition.supports_request?(request, stream: !!on_delta, require_tools: require_tools, model: target.model)
          effort = (target.processor == "openai") ? request.reasoning_effort.presence : nil
          # The operation's wall-clock budget (Ai::Deadline) bounds this attempt: its timeout is cut to what is left,
          # and with too little left nothing is sent (recorded as a blocked attempt, never billed).
          routed = request.with(model: target.model, reasoning_effort: effort, timeout: Deadline.clamp(request.timeout))
          adapter = target.adapter
          reservation = UsageMeter.reserve!(user: user, target: target, request: routed, adapter: adapter, stream: !!on_delta, authorize: authorize)
          usage_event_ids << reservation.id
        rescue Error => error
          error.provider_name = target.name
          error.usage_event_ids = usage_event_ids
          UsageMeter.blocked!(user: user, target: target, task: request.task, error: error)
          last_error = error
          next if index < targets.length - 1 && %i[unsupported unavailable].include?(error.code)
          raise
        end
        emitted = false
        begin
          stream = if on_delta
            ->(delta) {
              first_delta_ms ||= elapsed(request_started) if delta.present?
              emitted = true
              on_delta.call(delta)
            }
          end
          started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
          response = adapter.complete(routed, cancel: cancel, &stream)
          UsageMeter.finish!(user: user, reservation: reservation, target: target, response: response, duration_ms: elapsed(started), attempts: adapter.attempts)
          completed = true
          return Result.new(response: response, target: target, usage_event_ids: usage_event_ids)
        rescue Error => error
          # A timeout that the operation's own budget caused (its call was cut short, or no retry fitted) says nothing
          # about the provider: it does not open the circuit, which would refuse every other person for 15 s.
          Rails.cache.write(circuit_key(target), true, expires_in: 15.seconds) if %i[unavailable timeout].include?(error.code) && !Deadline.spent?
          error.provider_name = target.name
          error.usage_event_ids = usage_event_ids
          UsageMeter.finish!(user: user, reservation: reservation, target: target, error: error, duration_ms: elapsed(started), attempts: adapter.attempts)
          last_error = error
          raise unless !emitted && %i[unavailable timeout].include?(error.code) && index < targets.length - 1
        rescue StandardError
          # Anything else (a bug in an adapter, a callback that raised): the attempt may have reached the provider, so
          # its usage event is closed as an error now, with the conservative estimate, instead of staying "reserved"
          # until the reservation lapses. Every provider call ends in exactly one settled usage event.
          begin
            UsageMeter.finish!(user: user, reservation: reservation, target: target, error: Error.new(:failed), duration_ms: elapsed(started || request_started), attempts: adapter.attempts)
          rescue StandardError => metering
            Rails.logger.warn("[ai_gateway] usage event #{reservation.id} not settled: #{metering.class}")
          end
          raise
        end
      end
      raise last_error || Error.new(:not_configured)
    ensure
      # Monotonic gateway latency includes admission, retries, fallback and
      # accounting. A non-streamed or refused request has no first text delta.
      if request_started
        ActiveSupport::Notifications.instrument("ai.gateway_timing", streamed: !on_delta.nil?, completed: completed,
          first_text_delta_ms: first_delta_ms, duration_ms: elapsed(request_started))
      end
    end

    def circuit_key(target)
      scope = target.connection ? "credential/#{target.connection.id}" : "managed"
      revision = target.respond_to?(:revision) ? target.revision : nil
      "ai/circuit/v2/#{scope}/#{target.tier}/#{target.processor}/#{target.model}/#{revision}"
    end

    def elapsed(started) = ((Process.clock_gettime(Process::CLOCK_MONOTONIC) - started) * 1000).round
  end
end
