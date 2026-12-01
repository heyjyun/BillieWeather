module Finance
  # Development diagnostics for the authenticated developer's book. Only bounded
  # counts, timings, task names and managed route identifiers leave this service.
  module IntelligenceMetrics
    module_function

    def report(user, now: Time.current)
      events = user.ai_usage_events.where(created_at: now.beginning_of_month..now)
      managed = events.where(route: %w[managed own local]).where.not(provider: "baie")
      observed = managed.where("provider_attempts > 0")
      simulations = observed.where(simulated: true)
      attempts = observed.where(simulated: false)
      heads = Knowledge.heads(user)
      queue = LearningQueue.find_by(user_id: user.id)
      states = heads.group(:state).count
      distribution = attempts.group(:intelligence_layer).sum(:provider_attempts).transform_keys { |tier| tier || "Unattributed" }
      hits = user.finance_transactions.live.where(category_model: "baie-s0").count
      latency = attempts.where.not(duration_ms: nil).pick(*[0.50, 0.95, 0.99].map do |fraction|
        Arel.sql("percentile_disc(#{fraction}) WITHIN GROUP (ORDER BY duration_ms)")
      end)
      estimates = attempts.where(status: "ok")
      today = attempts.where(created_at: now.beginning_of_day..now)
      total = attempts.sum(:provider_attempts)
      simulated_metrics = simulations.group(:intelligence_layer, :task).sum(:provider_attempts).to_h do |(tier, task), count|
        ["#{tier || "Unattributed"} / #{task} attempts", count]
      end
      if simulations.exists?
        simulated_metrics.merge!("Fixture input tokens" => reported_sum(simulations, :input_tokens),
          "Fixture output tokens" => reported_sum(simulations, :output_tokens),
          "Estimated fixture cost (USD micros)" => estimated_cost(simulations))
      end
      {
        simulations: simulated_metrics,
        distribution: {"S0 learned classifications in current ledger" => hits}.merge(distribution),
        quality: {"Active validated rules" => states.fetch("active", 0), "Population accuracy" => nil,
                  "Merchant recognition accuracy" => nil, "Transfer detection accuracy" => nil, "Rule precision and recall" => nil,
                  "Revisions revoked by evaluation" => Knowledge.history(user).where(source: "evaluation", state: "revoked").count},
        learning: {"Last worker check (UTC)" => queue&.checked_at&.utc&.iso8601, "Worker retries" => queue&.failures,
                   "Processed knowledge version" => queue&.processed_version, "Knowledge version" => user.finance_knowledge_version, "Engine version" => Knowledge::ENGINE_VERSION}.merge(states),
        usage: {"Simulated attempts this month" => simulations.sum(:provider_attempts), "Live attempts this month" => total, "Provider attempts today" => today.sum(:provider_attempts), "Estimated avoided API cost" => nil,
                "Reported input tokens" => reported_sum(estimates, :input_tokens), "Reported output tokens" => reported_sum(estimates, :output_tokens),
                "Estimated cost (USD micros)" => estimated_cost(estimates), "Provider-invoiced cost" => nil,
                "Classification batches completed locally this month" => events.where(route: "local", provider: "baie").count},
        processors: attempts.group(:provider, :model).sum(:provider_attempts).to_h { |(provider, model), count| ["#{provider} / #{model}", count] },
        performance: {"Provider latency P50 (ms)" => latency&.first, "Provider latency P95 (ms)" => latency&.second,
                      "Provider latency P99 (ms)" => latency&.third, "Pending evaluations" => states.fetch("validated", 0),
                      "Learning job latency (ms)" => nil, "Knowledge lookup latency (ms)" => nil,
                      "Failed attempts" => attempts.where(status: "error").count, "Blocked attempts" => managed.where(simulated: false, status: "blocked").count},
        improvements: {"Unclassified ledger entries" => Categorizer.automatic(user).count,
                       "Conflicting human corrections" => Knowledge.history(user).where(source: "correction", state: "revoked").count,
                       "Monthly external categorization attempts" => attempts.where(task: Ai::Tasks::CATEGORIZE).sum(:provider_attempts)}
      }
    end

    def estimated_cost(scope)
      return unless scope.exists? && !scope.where(estimated_cost_micros: nil).exists?
      scope.sum(:estimated_cost_micros)
    end

    def reported_sum(scope, column)
      scope.where(usage_reported: true).sum(column) if scope.where(usage_reported: true).exists?
    end
  end
end
