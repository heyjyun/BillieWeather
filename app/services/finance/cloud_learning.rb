module Finance
  # Optional monthly nomination from two aggregate signs. Only the deterministic
  # evaluator can promote it. No ledger text, balances or identifiers leave Rails.
  module CloudLearning
    TASK = Ai::Tasks::INSIGHTS
    INSTRUCTIONS = Ai::InstructionRegistry.bind("Finance::CloudLearning::INSTRUCTIONS").text
    PATTERNS = ["none", *InsightPatterns::KEYS].freeze
    SCHEMA = {name: "monthly_observation", schema: {type: "object", properties: {
      pattern: {type: "string", enum: PATTERNS}
    }, required: ["pattern"], additionalProperties: false}}.freeze

    module_function

    def target(user)
      Ai::Router.candidates(user, TASK).first
    end

    # An opaque, owner-bound receipt for the displayed processor, endpoint, model,
    # credential and these exact aggregate fields. Rotation invalidates the receipt.
    def authorization(user, route)
      return unless route&.managed?
      return if route.revision.blank? || !route.same_connection?(Ai::LayerConfig.target(route.tier))
      data = ["monthly-observations-v2", user.id, route.processor, route.definition.base_url, route.model, route.revision]
      OpenSSL::HMAC.hexdigest("SHA256", Rails.application.secret_key_base, JSON.generate(data))
    end

    def configure!(user, preference, receipt)
      if receipt.blank?
        LearningQueue.where(user_id: user.id).update_all(authorization: nil, authorization_expires_at: nil)
        return
      end
      expected = authorization(user, target(user))
      raise ArgumentError unless expected && ActiveSupport::SecurityUtils.secure_compare(expected, receipt) && budget?(preference)
      LearningQueue.wake(user)
      row = LearningQueue.find_by!(user_id: user.id)
      row.update!(authorization: expected, authorization_expires_at: 90.days.from_now,
        next_nomination_at: row.next_nomination_at || Time.current)
    end

    def budget?(pref)
      pref.managed_ai_allowed? && pref.monthly_spend_limit_micros.to_i.positive? && pref.monthly_token_limit.to_i.positive?
    end

    def authorized?(user, row, route)
      row && row.authorization.present? && row.authorization_expires_at&.future? &&
        budget?(Ai::Preference.for(user)) && row.authorization == authorization(user, route)
    end

    def nominate(user, now, valid_lease)
      id = user.id
      row = LearningQueue.find_by(user_id: id)
      return unless row&.next_nomination_at && row.next_nomination_at <= now && valid_lease.call
      route = target(user)
      return unless authorized?(user, row, route)
      # Prioritize deterministic evaluation. Existing merchant evidence and known
      # observations never need a new paid nomination.
      return if Knowledge.heads(user).where(state: "validated").exists?
      first = user.finance_today(now).beginning_of_month
      snapshot = Snapshot.new(user: user, start_date: first - 2.months, end_date: first.yesterday).to_h
      months = snapshot[:monthly]
      return unless snapshot[:missing_valuations].zero? && months.length == 2
      input = {both_months_net_negative: months.all? { |m| m[:net].negative? },
               spending_increased: months.first[:expenses].positive? && months.last[:expenses] > months.first[:expenses]}
      known = Knowledge.heads(user).where(category_id: nil).where("expires_at > ?", now).pluck(:match_key)
      return unless InsightPatterns::KEYS.zip(input.values).any? { |key, matches| matches && !known.include?(key) }
      # Commit the monthly slot before transport, even if the worker later dies.
      admitted = user.with_lock do
        grant = LearningQueue.lock.find_by(user_id: id)
        next false unless grant&.next_nomination_at && grant.next_nomination_at <= now &&
          valid_lease.call && authorized?(user, grant, route)
        grant.update!(next_nomination_at: now.next_month.beginning_of_month)
      end
      return unless admitted
      request = Ai::Request.new(task: TASK, instructions: INSTRUCTIONS,
        messages: [{role: "user", content: input.to_json}], schema: SCHEMA, max_output_tokens: 48, timeout: 10)
      still_allowed = -> { valid_lease.call && authorized?(user, LearningQueue.find_by(user_id: id), route) }
      result = Ai::Gateway.complete(user: user, request: request, target: route, authorize: still_allowed)
      response = result.response
      answer = response.json
      raise Ai::Error, :invalid_result unless response.completed? && answer.is_a?(Hash) && answer.keys == ["pattern"] && PATTERNS.include?(answer["pattern"])
      lambda do
        raise Ai::Error, :consent_required unless still_allowed.call
        # Re-read financial facts after transport, then evaluate the nomination.
        fresh = Snapshot.new(user: user, start_date: first - 2.months, end_date: first.yesterday).to_h
        InsightPatterns.observe(user, fresh, proposal: answer["pattern"], tier: route.tier, usage_event_id: Array(result.usage_event_ids).last)
        true
      end
    end
  end
end
