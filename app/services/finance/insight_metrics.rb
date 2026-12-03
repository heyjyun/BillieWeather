module Finance
  # Internal-only observability for AI Insight 2.0 (owner's spec §13), modeled directly on
  # BillieCommand::Observability::Metrics: aggregates and metadata only, never per-person content,
  # read from data that already exists. This is NOT a control loop — nothing here feeds back into
  # generation, ranking, candidate promotion, or any other automatic decision, and it must never be
  # optimized toward (in particular: never used to chase a higher thumbs-up rate at the expense of
  # anything else). Support Admin only, via Admin::BaseController (404 for everyone else).
  #
  # Two different time semantics, stated once here rather than per method: InsightEvent/Insight/
  # KnowledgeRevision rows carry real timestamps, so those metrics accept `from:`/`to:` windows.
  # Finance::AssistantFeedback ratings live in Finance::Profile#assistant_state (a JSONB blob keyed
  # "insight_rating:<id>" => {rating, reasons, note}) with no stored timestamp at all, so helpfulness/
  # relevance/repetition-by-reason are lifetime-to-date totals, not windowed — this is a genuine data
  # gap, not an oversight; `helpfulness_report` says so in its own `windowed: false` field.
  module InsightMetrics
    module_function

    def summary(from: 30.days.ago, to: Time.current)
      {
        helpfulness: helpfulness_report,
        action_completion: action_completion_report(from: from, to: to),
        verified_outcomes: verified_outcomes_report,
        candidate_learning: candidate_learning_report(from: from, to: to),
        sync: sync_report,
        ai_usage: ai_usage_report(from: from, to: to)
      }
    end

    # Helpful/not_helpful counts, plus the reason distributions. The "accuracy"/"relevance"/
    # "repetition" figures below are proxies built from the person's own stated reason for a
    # not_helpful rating — there is no ground truth to check an insight's claims against, so these
    # are never presented as measuring real-world accuracy, only what people said about it.
    def helpfulness_report
      rating_counts = rating_sql("SELECT kv.value->>'rating' AS k, count(*) AS c FROM finance_profiles, jsonb_each(assistant_state) AS kv WHERE kv.key LIKE 'insight_rating:%' GROUP BY 1")
        .to_h { |row| [row["k"], row["c"]] }
      helpful = rating_counts["helpful"].to_i
      not_helpful = rating_counts["not_helpful"].to_i
      total = helpful + not_helpful
      reasons = reason_counts
      {
        windowed: false, helpful: helpful, not_helpful: not_helpful,
        helpful_ratio: total.zero? ? nil : (helpful * 100.0 / total).round(1),
        positive_reasons: reasons[:positive], negative_reasons: reasons[:negative],
        not_helpful_reason_total: reasons[:negative].values.sum,
        accuracy_proxy_pct: reason_share(reasons[:negative], "incorrect_information"),
        relevance_gap_pct: reason_share(reasons[:negative], "not_relevant_to_me"),
        repetition_pct: reason_share(reasons[:negative], "too_repetitive"),
        note: "accuracy_proxy/relevance_gap/repetition are shares of self-reported not_helpful reasons, not verified correctness — there is no ground-truth label to check insights against."
      }
    end

    # InsightEvent is an append-only log (never edited), so counting "action_initiated" and
    # "action_completed"/"action_failed" events directly gives a true completion rate out of every
    # action a person actually started — unlike Insight#action_state, which only ever shows the
    # current state, not how many times a card has been initiated overall.
    def action_completion_report(from: 30.days.ago, to: Time.current)
      counts = Finance::InsightEvent.where(occurred_at: from..to).where(kind: %w[action_initiated action_completed action_failed])
        .group(:kind).count
      initiated = counts["action_initiated"].to_i
      completed = counts["action_completed"].to_i
      failed = counts["action_failed"].to_i
      {windowed: true, initiated: initiated, completed: completed, failed: failed,
       completion_rate_pct: initiated.zero? ? nil : (completed * 100.0 / initiated).round(1)}
    end

    # outcome_state is a point-in-time field on the insight itself (not an event log), so this is
    # "how many cards currently sit in each outcome state", not a rate over a time window.
    def verified_outcomes_report
      counts = Finance::Insight.cards.group(:outcome_state).count
      eligible = counts.values.sum
      verified = counts["verified"].to_i
      {windowed: false, pending: counts["pending"].to_i, observed: counts["observed"].to_i, verified: verified, eligible: eligible,
       verified_rate_pct: eligible.zero? ? nil : (verified * 100.0 / eligible).round(1)}
    end

    # Finance::KnowledgeRevision is append-only (readonly? => persisted?), so grouping by state/source
    # directly is safe — the same data Finance::LearningCenter reads per-user, aggregated instead.
    def candidate_learning_report(from: 30.days.ago, to: Time.current)
      scope = Finance::KnowledgeRevision.where(created_at: from..to)
      states = scope.group(:state).count
      sources = scope.group(:source).count
      candidates = states.values_at("candidate", "shadow").compact.sum
      accepted = states["active"].to_i
      rollbacks = sources["rollback"].to_i
      corrections = sources.values_at("user_review", "correction").compact.sum
      {windowed: true, candidates_created: candidates, accepted: accepted,
       acceptance_rate_pct: (candidates + accepted).zero? ? nil : (accepted * 100.0 / (candidates + accepted)).round(1),
       rollbacks: rollbacks, corrections: corrections, by_state: states, by_source: sources}
    end

    # Phase 1's offline-sync commit (2c88f927) routes insight:/insight_rating: writes through
    # AssistantPreferencesController's existing device-sync path (Finance::AssistantFeedback.apply),
    # which logs nothing queryable about conflicts or applies anywhere in the codebase today. This is
    # a genuine gap, not something this read-only service can answer without a new migration (out of
    # scope for this workstream per the Phase 2 contract) — reported honestly rather than invented.
    def sync_report
      {available: false, note: "Finance::AssistantFeedback.apply and AssistantPreferencesController log no sync/conflict telemetry today; would need a new migration to track, which is out of scope here."}
    end

    # Ai::UsageEvent (app/models/ai/usage_event.rb) is a plain, public ActiveRecord model — not one of
    # BAIE's internal service files — so reading it here is the same kind of read CommandIntelligence
    # does on CommandRequest. task: "insights" is Ai::Tasks::INSIGHTS.
    def ai_usage_report(from: 30.days.ago, to: Time.current)
      scope = Ai::UsageEvent.where(task: Ai::Tasks::INSIGHTS, created_at: from..to)
      total = scope.count
      latency = scope.where.not(duration_ms: nil).pick(Arel.sql("percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms)"),
        Arel.sql("percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms)"), Arel.sql("avg(duration_ms)"))
      {windowed: true, requests: total, ok: scope.where(status: "ok").count, errors: scope.where(status: "error").count,
       cost_micros: scope.sum(:cost_micros), input_tokens: scope.sum(:input_tokens), output_tokens: scope.sum(:output_tokens),
       latency_ms: {p50: latency&.first&.round, p95: latency&.second&.round, average: latency&.third&.to_f&.round}}
    end

    def reason_counts
      positive = rating_sql(
        "SELECT reason AS k, count(*) AS c FROM finance_profiles, jsonb_each(assistant_state) AS kv, " \
        "jsonb_array_elements_text(coalesce(kv.value->'reasons', '[]'::jsonb)) AS reason " \
        "WHERE kv.key LIKE 'insight_rating:%' AND kv.value->>'rating' = 'helpful' GROUP BY 1"
      ).to_h { |row| [row["k"], row["c"].to_i] }
      negative = rating_sql(
        "SELECT reason AS k, count(*) AS c FROM finance_profiles, jsonb_each(assistant_state) AS kv, " \
        "jsonb_array_elements_text(coalesce(kv.value->'reasons', '[]'::jsonb)) AS reason " \
        "WHERE kv.key LIKE 'insight_rating:%' AND kv.value->>'rating' = 'not_helpful' GROUP BY 1"
      ).to_h { |row| [row["k"], row["c"].to_i] }
      {positive: positive, negative: negative}
    end

    def reason_share(negative_reasons, key)
      return nil unless negative_reasons.key?(key)
      total = negative_reasons.values.sum
      return nil if total.zero?
      (negative_reasons[key].to_i * 100.0 / total).round(1)
    end

    # jsonb_each/jsonb_array_elements_text have no ActiveRecord/Arel equivalent that reads cleanly,
    # so this is raw SQL against a table-only, no-interpolation query (every WHERE clause here is a
    # fixed literal, never user input).
    def rating_sql(sql) = ActiveRecord::Base.connection.select_all(sql).to_a
    private_class_method :rating_sql
  end
end
