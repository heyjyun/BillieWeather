module Ai
  # Writes the execution audit log / usage meter (Ai::UsageEvent).
  module UsageMeter
    module_function

    def reserve!(user:, target:, request:, adapter:, stream:, authorize: nil)
      input, output = adapter.estimated_tokens(request, stream: stream)
      attempts = adapter.maximum_attempts(stream: stream)
      cost = estimated_cost(target, target.model, input, output)
      proposed = {tokens: (input + output) * attempts, cost_micros: cost && cost * attempts}
      user.with_lock do
        now = Time.current
        user.ai_usage_events.where(status: "reserved", reserved_until: ..now).update_all(status: "error", error_code: "timeout", reserved_until: nil)
        current_target = Router.execution_targets(user, request.task, target).first
        raise Error, :not_configured unless current_target
        raise Error, :consent_required if authorize && !authorize.call
        Policy.check!(user, Preference.for(user), current_target, proposed: proposed, now: now)
        user.ai_usage_events.create!(event_attributes(target, request.task).merge(status: "reserved", created_at: now,
          reserved_until: now + ((request.timeout + 6) * attempts + 15).seconds, accounted_tokens: proposed[:tokens],
          accounted_cost_micros: proposed[:cost_micros]))
      end
    end

    def finish!(user:, reservation:, target:, response: nil, error: nil, duration_ms:, attempts:)
      input = response&.input_tokens
      output = response&.output_tokens
      reported = [input, output].all? { |tokens| tokens.is_a?(Integer) && tokens.between?(0, 2_147_483_647) }
      returned_model = response&.model
      model = if returned_model.is_a?(String) && CredentialRegistry::MODEL.match?(returned_model) && !Finance::ProviderPrivacy.sensitive?(returned_model)
        returned_model
      else
        target.model
      end
      cost = estimated_cost(target, model, input, output) if reported
      if reported && cost.nil? && model != target.model
        cost = estimated_cost(target, target.model, input, output)
      end
      account_exact_usage = reported && attempts == 1
      unused = attempts.zero?
      user.with_lock do
        user.ai_usage_events.where(id: reservation.id).update_all(
          status: error ? "error" : "ok", error_code: error&.code&.to_s, model: model, reserved_until: nil,
          input_tokens: reported ? input : 0, output_tokens: reported ? output : 0, cost_micros: cost || 0,
          usage_reported: reported, provider_attempts: attempts, duration_ms: duration_ms,
          accounted_tokens: unused ? 0 : (account_exact_usage ? input + output : reservation.accounted_tokens),
          accounted_cost_micros: unused ? 0 : (account_exact_usage && cost ? cost : reservation.accounted_cost_micros),
          tool_calls: Array(response&.tool_calls).first(20).map { |call| {name: call[:name].to_s.first(120)} }
        )
      end
    end

    def blocked!(user:, target:, task:, error:)
      user.ai_usage_events.create!(event_attributes(target, task).merge(status: "blocked", error_code: error.code.to_s,
        created_at: Time.current, usage_reported: false, provider_attempts: 0))
    end

    def estimated_cost(target, model, input, output)
      return 0 if target.local?
      ModelPrice.cost_micros(provider: target.processor, model: model, input_tokens: input, output_tokens: output)
    end

    def event_attributes(target, task)
      {connection_id: target.connection&.id, simulated: Rails.env.test?, route: target.route, provider: target.processor, model: target.model,
       task: task.to_s.first(40), billable_to_billieweather: target.managed?}
    end
  end
end
