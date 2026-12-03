module Ai
  # Owner-scoped, 90-calendar-day aggregates. Rows predating tier provenance
  # remain unattributed. Group in PostgreSQL so the report size is independent of volume.
  module LayerMetrics
    DAYS = 90
    # A retry can contain usage for its final response only. Estimates cover all
    # attempts, while actual charges and measured tokens require a single attempt.
    # Rows explicitly settled without a provider call do not affect totals.
    USAGE_TOTALS = {
      input_tokens: "provider_attempts = 1 AND usage_reported AND input_tokens IS NOT NULL",
      output_tokens: "provider_attempts = 1 AND usage_reported AND output_tokens IS NOT NULL",
      estimated_tokens: "estimated_tokens IS NOT NULL",
      estimated_cost_micros: "estimated_cost_micros IS NOT NULL",
      actual_cost_micros: "provider_attempts = 1 AND actual_cost_micros IS NOT NULL"
    }.map do |column, complete|
      "CASE WHEN BOOL_AND(status <> 'reserved' AND provider_attempts IS NOT NULL AND " \
        "(provider_attempts = 0 OR COALESCE((#{complete}), FALSE))) " \
        "THEN SUM(#{column}) FILTER (WHERE provider_attempts > 0) END AS #{column}"
    end.join(", ").freeze
    SUMMARY = <<~SQL.squish.freeze
      COUNT(*) FILTER (WHERE provider_attempts > 0) AS requests,
      COALESCE(SUM(provider_attempts), 0) AS attempts,
      COUNT(*) FILTER (WHERE status = 'blocked') AS blocked,
      COUNT(*) FILTER (WHERE status = 'ok' AND provider_attempts > 0) AS successes,
      COUNT(*) FILTER (WHERE status = 'error' AND provider_attempts > 0) AS failures,
      COUNT(*) FILTER (WHERE status = 'error' AND provider_attempts IS NULL) AS unconfirmed,
      COUNT(*) FILTER (WHERE error_code = 'rate_limited') AS rate_limited,
      COUNT(*) FILTER (WHERE error_code = 'quota') AS quota_exhausted,
      #{USAGE_TOTALS},
      COUNT(actual_cost_micros) AS actual_cost_reports,
      COUNT(*) FILTER (WHERE usage_reported) AS token_reports,
      COUNT(estimated_cost_micros) FILTER (WHERE provider_attempts > 0) AS cost_estimates,
      AVG(duration_ms) FILTER (WHERE provider_attempts > 0) AS mean,
      PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE provider_attempts > 0) AS p50,
      PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE provider_attempts > 0) AS p95,
      PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE provider_attempts > 0) AS p99,
      AVG(decision_confidence) AS mean_confidence
    SQL
    COUNTERS = %w[requests attempts blocked successes failures unconfirmed rate_limited quota_exhausted actual_cost_reports token_reports cost_estimates].freeze
    TOTALS = %w[input_tokens output_tokens estimated_tokens estimated_cost_micros actual_cost_micros].freeze

    module_function

    def for(user, tier)
      LayerConfig.definition(tier)
      since = (Date.current - (DAYS - 1)).beginning_of_day
      events = user.ai_usage_events.where(runtime_environment: LayerConfig.environment)
      layer = events.where(intelligence_layer: tier)
      recent = layer.since(since)
      summaries = recent.group(:simulated).select(:simulated, Arel.sql(SUMMARY)).index_by(&:simulated)
      units = recent.where.not(billing_unit: nil).group(:simulated, :billing_unit).sum(:billing_quantity)
      estimated_units = recent.where("provider_attempts > 0").where.not(estimated_billing_unit: nil)
        .group(:simulated, :estimated_billing_unit).sum(:estimated_billing_quantity)
      labels = Finance::ClassificationOutcome.where(user_id: user.id).joins(
        "JOIN ai_usage_events e ON e.id = finance_classification_outcomes.usage_event_id AND e.user_id = finance_classification_outcomes.user_id"
      ).where("e.runtime_environment = ?", LayerConfig.environment)
      reviewed = labels.where("e.intelligence_layer = ?", tier).where(reviewed_at: since..).group("e.simulated", :correct).count
      promotions = Finance::KnowledgeRevision.where(user_id: user.id, state: "active", source: "evaluation", created_at: since..)
        .joins("JOIN ai_usage_events e ON e.id = finance_knowledge_revisions.origin_usage_event_id AND e.user_id = finance_knowledge_revisions.user_id")
        .where("e.runtime_environment = ? AND e.intelligence_layer = ?", LayerConfig.environment, tier)
        .group("e.simulated", Arel.sql("DATE(finance_knowledge_revisions.created_at)")).count

      history = Hash.new { |h, (sim, date)|
        h[[sim, date]] = {date: date.to_s, simulated: sim, requests: 0,
              s0_decisions: 0, learned_decisions: 0, external_decisions: 0, learning_promotions: 0,
              input_tokens: nil, output_tokens: nil, estimated_cost_micros: nil, actual_cost_micros: nil}
      }
      recent.group(:simulated, Arel.sql("DATE(created_at)"))
        .having("COUNT(*) FILTER (WHERE provider_attempts > 0 OR provider_attempts IS NULL OR status = 'reserved') > 0")
        .select(:simulated, Arel.sql("DATE(created_at) AS day, COUNT(*) FILTER (WHERE provider_attempts > 0) AS requests, #{USAGE_TOTALS}"))
        .each do |row|
          history[[row.simulated, row.day]].merge!(requests: row.requests.to_i, input_tokens: row.input_tokens&.to_i,
            output_tokens: row.output_tokens&.to_i, estimated_cost_micros: row.estimated_cost_micros&.to_i,
            actual_cost_micros: row.actual_cost_micros&.to_i)
      end
      events.since(since).where(intelligence_layer: "S0").group(:simulated, Arel.sql("DATE(created_at)"))
        .pluck(:simulated, Arel.sql("DATE(created_at), SUM(s0_decisions), SUM(learned_decisions)")).each do |sim, day, all, learned|
        history[[sim, day]].merge!(s0_decisions: all.to_i, learned_decisions: learned.to_i)
      end
      labels.where(finance_classification_outcomes: {created_at: since..}).group("e.simulated", Arel.sql("DATE(finance_classification_outcomes.created_at)")).count.each do |key, count|
        history[key][:external_decisions] = count
      end
      promotions.each { |key, count| history[key][:learning_promotions] = count }
      report = {days: DAYS, history: history.values.sort_by { |day| [day[:date], day[:simulated] ? 1 : 0] }}
      {live: false, simulated: true}.each do |kind, sim|
        raw = summaries[sim]&.attributes || {}
        result = COUNTERS.to_h { |k| [k, raw[k].to_i] }.merge(TOTALS.to_h { |k| [k, raw[k]&.to_i] })
        n = result["successes"] + result["failures"]
        correct = reviewed.fetch([sim, true], 0)
        checked = correct + reviewed.fetch([sim, false], 0)
        report[kind] = result.merge(success_rate: (result["successes"].fdiv(n) if n.positive?),
          failure_rate: (result["failures"].fdiv(n) if n.positive?), validated_outcomes: checked,
          classification_accuracy: (correct.fdiv(checked) if checked.positive?), mean_confidence: raw["mean_confidence"]&.to_f,
          latency_ms: %w[mean p50 p95 p99].to_h { |k| [k, raw[k]&.to_f&.round(2)] },
          estimated_billing_units: estimated_units.filter_map { |(group, unit), qty| [unit, qty.to_i] if group == sim }.to_h,
          billing_units: units.filter_map { |(group, unit), qty| [unit, qty.to_i] if group == sim }.to_h,
          learning_promotions: promotions.sum { |(group, _), count| (group == sim) ? count : 0 })
      end
      report
    end
  end
end
