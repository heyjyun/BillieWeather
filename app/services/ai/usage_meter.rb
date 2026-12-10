module Ai
  # Writes the execution audit log / usage meter (Ai::UsageEvent).
  module UsageMeter
    module_function

    def reserve!(user:, target:, request:, adapter:, stream:, authorize: nil)
      PricingRegistry.ensure_synced! # once per process: stored prices for every registry and configured model
      input, output = adapter.estimated_tokens(request, stream: stream)
      attempts = adapter.maximum_attempts(stream: stream)
      units = adapter.estimated_billing_units(request) if adapter.respond_to?(:estimated_billing_units)
      cost = if units
        ModelPrice.unit_cost(target.processor, target.model, *units)
      else
        estimated_cost(target, target.model, input, output)
      end
      proposed = {tokens: (input + output) * attempts, cost_micros: cost && cost * attempts}
      user.with_lock do
        now = Time.current
        user.ai_usage_events.where(status: "reserved", reserved_until: ..now).update_all(status: "error", error_code: "timeout", reserved_until: nil)
        current_target = Router.execution_targets(user, request.task, target).first
        raise Error, :not_configured unless current_target
        CredentialRegistry.lock_tier!(current_target)
        if Current.purpose == :ask_billie && request.task == Tasks::AGENT && !Finance::AskBilliePermission.currently_allowed?(user)
          raise Error, :consent_required
        end
        raise Error, :consent_required if authorize && !authorize.call
        Policy.check!(user, Preference.for(user), current_target, proposed: proposed, now: now)
        budget = Current.evaluation_budget
        budget&.reserve!(proposed[:cost_micros])
        reservation = user.ai_usage_events.create!(event_attributes(target, request.task).merge(status: "reserved", created_at: now,
          reserved_until: now + ((request.timeout + 6) * attempts + 15).seconds, accounted_tokens: proposed[:tokens],
          estimated_tokens: proposed[:tokens], estimated_cost_micros: proposed[:cost_micros],
          estimated_billing_unit: units&.first, estimated_billing_quantity: units && units.last * attempts,
          accounted_cost_micros: proposed[:cost_micros]))
        if (run = Finance::LearningRun::Context.run)
          run.lock!
          ids = Array(run.statistics["usage_event_ids"] || run.usage_event_id) | [reservation.id]
          run.update!(cost_micros: nil, usage_event_id: reservation.id, statistics: run.statistics.merge("usage_event_ids" => ids))
        end
        budget.event_ids << reservation.id if budget
        reservation
      end
    end

    def finish!(user:, reservation:, target:, duration_ms:, attempts:, response: nil, error: nil)
      input = response&.input_tokens
      output = response&.output_tokens
      reported = [input, output].all? { |tokens| tokens.is_a?(Integer) && tokens.between?(0, 2_147_483_647) }
      returned_model = response&.model
      model = if returned_model.is_a?(String) && CredentialRegistry::MODEL.match?(returned_model) && !Finance::ProviderPrivacy.sensitive?(returned_model)
        returned_model
      else
        target.model
      end
      if reported
        cost = estimated_cost(target, model, input, output)
        cost ||= estimated_cost(target, target.model, input, output) if model != target.model
      end
      unit = response&.billing_unit
      quantity = nonnegative_count(response&.billing_quantity)
      unit = nil unless unit == "decisions" && quantity && quantity <= 2_147_483_647
      quantity = nil unless unit
      actual = nonnegative_count(response&.actual_cost_micros)
      # A provider that quotes per decision instead of per token (none of the current layers) is priced per unit.
      cost = ModelPrice.unit_cost(target.processor, target.model, unit, quantity) if unit
      confidence = response&.decision_confidence
      confidence = nil unless confidence.is_a?(Numeric) && confidence.finite? && confidence.between?(0, 1)
      account_exact_usage = reported && attempts == 1
      unused = attempts.zero?
      updated = user.with_lock do
        affected = user.ai_usage_events.where(id: reservation.id, status: "reserved").update_all(
          status: error ? "error" : "ok", error_code: error&.code&.to_s, model: model, reserved_until: nil,
          input_tokens: reported ? input : 0, output_tokens: reported ? output : 0, cost_micros: cost || 0,
          usage_reported: reported, provider_attempts: attempts, duration_ms: duration_ms,
          estimated_cost_micros: if unused
                                   nil
                                 else
                                   ((attempts == 1 && cost) ? cost : reservation.estimated_cost_micros)
                                 end,
          actual_cost_micros: actual, billing_unit: unit, billing_quantity: quantity, decision_confidence: confidence,
          accounted_tokens: if unused
                              0
                            else
                              (account_exact_usage ? input + output : reservation.accounted_tokens)
                            end,
          accounted_cost_micros: if unused
                                   0
                                 else
                                   ((attempts == 1) ? actual || cost || reservation.accounted_cost_micros : reservation.accounted_cost_micros)
                                 end,
          tool_calls: Array(response&.tool_calls).first(20).map { |call| {name: call[:name].to_s.first(120)} }
        )
        next affected if affected.zero?
        if attempts.positive? && %w[S1 S2 S3].include?(target.tier)
          scope = Finance::LearningScope.for_user(user)
          scope.record!("signal_#{target.tier.downcase}") unless error
          scope.record!("external_classification", quantity: attempts) if !target.local? && reservation.task == Tasks::CATEGORIZE
        end
        if (run = Finance::LearningRun::Context.run)
          run.lock!
          ids = Array(run.statistics["usage_event_ids"] || run.usage_event_id)
          measured = TaskUsage.summary(user, ids)
          run.update!(cost_micros: measured[:cost_micros], statistics: run.statistics.merge("cost_kind" => measured[:cost_kind]))
        end
        affected
      end
      Current.evaluation_budget&.settle!(reserved: reservation.estimated_cost_micros, observed: [actual, cost].compact.max) if updated.positive?
      updated
    end

    def blocked!(user:, target:, task:, error:)
      user.ai_usage_events.create!(event_attributes(target, task).merge(status: "blocked", error_code: error.code.to_s,
        created_at: Time.current, usage_reported: false, provider_attempts: 0))
    end

    def estimated_cost(target, model, input, output)
      return 0 if target.local?
      ModelPrice.cost_micros(provider: target.processor, model: model, input_tokens: input, output_tokens: output)
    end

    def nonnegative_count(value)
      value if value.is_a?(Integer) && value.between?(0, 2**63 - 1)
    end

    def record_s0!(user, decisions:, learned:, abstained: 0)
      if decisions.positive? || abstained.positive?
        scope = Finance::LearningScope.for_user(user)
        scope.record!("s0_classified", quantity: decisions)
        scope.record!("s0_abstained", quantity: abstained)
        scope.record!("merchant_recognized", quantity: learned)
      end
      return if decisions.zero?
      user.ai_usage_events.create!(route: "local", provider: "baie", model: Finance::Knowledge::ENGINE_VERSION,
        intelligence_layer: "S0", runtime_environment: LayerConfig.environment, task: Tasks::CATEGORIZE,
        status: "ok", s0_decisions: decisions, learned_decisions: learned, simulated: Rails.env.test?,
        provider_attempts: 0, billable_to_billieweather: false, created_at: Time.current)
    end

    def event_attributes(target, task)
      tier = target.tier || Router.tier(task)
      ref = if target.connection
        "connection/#{target.connection.id}"
      elsif LayerConfig::SYSTEMS.key?(tier) && LayerConfig.provider(tier) == target.processor
        LayerConfig.reference(tier)
      end
      {intelligence_layer: tier, runtime_environment: LayerConfig.environment, credential_reference: ref, requested_model: target.model,
       connection_id: target.connection&.id, simulated: Rails.env.test?, route: target.route, provider: target.processor, model: target.model,
       task: task.to_s.first(40), billable_to_billieweather: target.managed?}
    end
  end
end
