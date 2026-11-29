module Ai
  # The single entry point for every AI request in BillieWeather. Routes by the person's
  # preferences (Router), enforces permissions, limits and entitlements (Policy), refuses
  # credential-like or account-number-like content (Finance::ProviderPrivacy), runs the adapter,
  # and records every attempt (UsageMeter). Approved fallbacks are tried only after a transient
  # failure (unavailable, timeout, rate limit, quota).
  module Gateway
    Result = Data.define(:response, :target) do
      def text = response.text
      def provider_name = target.name
    end

    module_function

    def complete(user:, request:, cancel: nil, &on_delta)
      raise Error, :sensitive_content if request.messages.any? { |message| Finance::ProviderPrivacy.sensitive?(message[:content].to_s) }
      preference = Preference.for(user)
      targets = Router.candidates(user, request.task)
      raise Error, :not_configured if targets.empty?
      last_error = nil
      targets.each_with_index do |target, index|
        started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
        begin
          Policy.check!(user, preference, target)
        rescue Error => error
          error.provider_name = target.name
          UsageMeter.record!(user: user, target: target, task: request.task, status: "blocked", error: error)
          last_error = error
          next if index < targets.length - 1
          raise
        end
        begin
          effort = target.managed? ? (request.reasoning_effort.presence || Managed.reasoning_effort.presence) : request.reasoning_effort
          response = target.adapter.complete(request.with(model: target.model, reasoning_effort: effort), cancel: cancel, &on_delta)
          UsageMeter.record!(user: user, target: target, task: request.task, status: "ok", response: response, duration_ms: elapsed(started),
            tool_calls: response.tool_calls.map { |call| {name: call[:name]} })
          return Result.new(response: response, target: target)
        rescue Error => error
          error.provider_name = target.name
          UsageMeter.record!(user: user, target: target, task: request.task, status: "error", error: error, duration_ms: elapsed(started))
          last_error = error
          raise unless error.transient? && index < targets.length - 1
        end
      end
      raise last_error || Error.new(:not_configured)
    end

    def elapsed(started) = ((Process.clock_gettime(Process::CLOCK_MONOTONIC) - started) * 1000).round
  end
end
