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

    def complete(user:, request:, cancel: nil, target: nil, require_tools: false, &on_delta)
      raise Error, :sensitive_content if request.messages.any? { |message| Finance::ProviderPrivacy.sensitive?(message[:content].to_s) }
      targets = Router.candidates(user, request.task)
      targets = targets.select { |candidate| candidate.same_connection?(target) } if target
      raise Error, :not_configured if targets.empty?
      last_error = nil
      usage_event_ids = []
      targets.each_with_index do |target, index|
        started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
        begin
          raise Error, :unavailable if Rails.cache.read(circuit_key(target))
          definition = target.definition
          raise Error, :unsupported if (require_tools || request.tools.present?) && !definition.tools
          raise Error, :unsupported if request.schema && !definition.structured
          raise Error, :unsupported if on_delta && !definition.streaming
          effort = (target.processor == "openai") ? (request.reasoning_effort.presence || Managed.reasoning_effort.presence) : nil
          routed = request.with(model: target.model, reasoning_effort: effort)
          adapter = target.adapter
          reservation = UsageMeter.reserve!(user: user, target: target, request: routed, adapter: adapter, stream: !!on_delta)
          usage_event_ids << reservation.id
        rescue Error => error
          error.provider_name = target.name
          UsageMeter.blocked!(user: user, target: target, task: request.task, error: error)
          last_error = error
          next if index < targets.length - 1
          raise
        end
        emitted = false
        begin
          stream = if on_delta
            ->(delta) { emitted = true; on_delta.call(delta) }
          end
          response = adapter.complete(routed, cancel: cancel, &stream)
          UsageMeter.finish!(user: user, reservation: reservation, target: target, response: response, duration_ms: elapsed(started), attempts: adapter.attempts)
          return Result.new(response: response, target: target, usage_event_ids: usage_event_ids)
        rescue Error => error
          Rails.cache.write(circuit_key(target), true, expires_in: 15.seconds) if %i[unavailable timeout].include?(error.code)
          error.provider_name = target.name
          UsageMeter.finish!(user: user, reservation: reservation, target: target, error: error, duration_ms: elapsed(started), attempts: adapter.attempts)
          last_error = error
          raise unless !emitted && error.transient? && index < targets.length - 1
        end
      end
      raise last_error || Error.new(:not_configured)
    end

    def circuit_key(target)
      scope = target.connection ? "credential/#{target.connection.id}" : "managed"
      "ai/circuit/v1/#{scope}/#{target.processor}/#{target.model}"
    end

    def elapsed(started) = ((Process.clock_gettime(Process::CLOCK_MONOTONIC) - started) * 1000).round
  end
end
