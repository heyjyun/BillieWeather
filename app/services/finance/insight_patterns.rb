module Finance
  # Model output can nominate a named observation. Only complete, consecutive
  # calendar months valued by Snapshot can confirm it. Each nomination remains private.
  module InsightPatterns
    KEYS = %w[pattern/net_outflow pattern/spending_growth].freeze

    module_function

    def schema(base)
      base.merge(properties: base.fetch(:properties).merge(pattern: {type: "string", enum: ["none"] + KEYS}),
        required: base.fetch(:required) + ["pattern"])
    end

    def label(key)
      (key == KEYS.first) ? I18n.t("billie.knowledge.net_outflow", default: "Spending exceeded income in both months.") :
        I18n.t("billie.knowledge.spending_growth", default: "Spending increased between the two months.")
    end

    def matches?(key, left, right)
      case key
      when KEYS.first then [left, right].all? { |month| month.fetch(:net).negative? }
      when KEYS.last then left.fetch(:expenses).positive? && right.fetch(:expenses) > left.fetch(:expenses)
      else false
      end
    end

    # A rollback can restore an observation only while its reviewed evidence is
    # still current and two complete months continue to support its predicate.
    def restorable?(user, row)
      return false unless KEYS.include?(row.match_key) && row.evidence.uniq.size >= 2 && row.expires_at.future?
      first = user.finance_today.beginning_of_month
      snapshot = Snapshot.new(user: user, start_date: first - 2.months, end_date: first.yesterday).to_h
      return false unless snapshot[:missing_valuations].zero?
      months = [first - 2.months, first.prev_month].map do |date|
        snapshot.fetch(:monthly).find { |month| month.fetch(:month).to_date == date }
      end
      months.all? && matches?(row.match_key, *months)
    end

    def observe(user, snapshot, proposal:, tier:, usage_event_id: nil)
      return [] unless snapshot[:missing_valuations].to_i.zero?
      latest = user.finance_today.beginning_of_month.prev_month
      # Future-dated imports must not enter the discovery or evaluation sample.
      left, right = [latest.prev_month, latest].map do |date|
        snapshot.fetch(:monthly).find { |row| row.fetch(:month).to_date == date }
      end
      return [] unless left && right
      period = latest.year * 100 + latest.month
      KEYS.select do |key|
        row = Knowledge.head(user, key)
        match = matches?(key, left, right)
        if (!row || row.state == "expired" || row.expires_at.past?) && key == proposal && %w[S2 S3 local_review].include?(tier)
          source = {"S2" => "managed_summary", "S3" => "managed_reasoning", "local_review" => "local_review"}.fetch(tier)
          origin_id = user.ai_usage_events.where(id: usage_event_id, intelligence_layer: tier, status: "ok").pick(:id) if usage_event_id
          last_input = snapshot.fetch(:monthly).map { |month| month.fetch(:month).to_date }.max
          seen_through = [period, last_input.year * 100 + last_input.month].max
          Knowledge.record_pattern(user, key, "candidate", source, [seen_through], origin_id: origin_id)
          Knowledge.record_pattern(user, key, match ? "shadow" : "revoked", "evaluation", [seen_through], origin_id: origin_id)
          next false
        end
        next false unless row && row.schema_version == Knowledge::SCHEMA_VERSION && row.expires_at.future?
        if row.state == "shadow" && period > row.evidence.last
          original = Date.new(row.evidence.first / 100, row.evidence.first % 100, 1)
          # Both shadow months must postdate discovery, including input the model saw.
          next false unless latest.prev_month > [original, row.created_at.to_date.beginning_of_month].max
          Knowledge.record_pattern(user, key, match ? "active" : "revoked", "evaluation", [row.evidence.first, period], origin_id: row.origin_usage_event_id)
          next match
        end
        if row.state == "active" && !match
          Knowledge.record_pattern(user, key, "revoked", "evaluation", row.evidence, origin_id: row.origin_usage_event_id)
        end
        row.state == "active" && match
      end
    end
  end
end
