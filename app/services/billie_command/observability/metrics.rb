module BillieCommand
  module Observability
    # Aggregates for Support Admin › Command Intelligence, computed from CommandRequest metadata only
    # (never from input text). Rates are execution outcomes, not semantic accuracy: a successful write
    # proves the database accepted it, not that the command was understood correctly. Accuracy needs
    # validated labels (Phase 8 evaluations) and is shown only from those.
    class Metrics
      Row = Data.define(:key, :count, :share)

      def initialize(from:, to: Time.current, user_id: nil)
        @scope = CommandRequest.where(created_at: from..to)
        @scope = @scope.where(user_id: user_id) if user_id
        @from, @to = from, to
      end

      def total = @scope.count

      def rate(condition)
        return nil if total.zero?
        (@scope.where(condition).count * 100.0 / total).round(1)
      end

      def summary
        statuses = @scope.group(:status).count
        {
          total: total,
          system1_rate: rate(route: %w[system1_client system1_server]),
          system2_rate: rate(route: "system2"),
          api_requests: @scope.where(route: "system2").where("jsonb_array_length(usage_event_ids) > 0").sum("jsonb_array_length(usage_event_ids)"),
          input_tokens: @scope.sum(:input_tokens), output_tokens: @scope.sum(:output_tokens),
          actual_cost_micros: @scope.where(cost_kind: "actual").sum(:cost_micros), estimated_cost_micros: @scope.where(cost_kind: "estimated").sum(:cost_micros),
          completed_rate: pct(statuses["completed"]), clarification_rate: rate("validation_outcome = 'clarification'"),
          confirmation_rate: rate("confirmation_outcome IS NOT NULL"), confirmed: @scope.where(confirmation_outcome: "confirmed").count,
          cancelled: @scope.where(confirmation_outcome: "cancelled").count, failure_rate: pct(statuses.slice("failed", "rejected", "unsupported").values.sum),
          undo_rate: rate(undone: true), repair_rate: rate(repair_attempted: true),
          latency: latency
        }
      end

      def latency
        rows = @scope.where.not(total_ms: nil)
        return {} if rows.none?
        percentiles = rows.pick(Arel.sql("percentile_cont(0.5) WITHIN GROUP (ORDER BY total_ms)"), Arel.sql("percentile_cont(0.95) WITHIN GROUP (ORDER BY total_ms)"),
          Arel.sql("percentile_cont(0.99) WITHIN GROUP (ORDER BY total_ms)"), Arel.sql("avg(total_ms)"), Arel.sql("count(*)"))
        parse = @scope.where.not(parse_ms: nil).group(:route).average(:parse_ms).transform_values { |v| v.to_f.round }
        {p50: percentiles[0]&.round, p95: percentiles[1]&.round, p99: percentiles[2]&.round, average: percentiles[3]&.to_f&.round, samples: percentiles[4], parse_by_route: parse}
      end

      def by(column, limit: 20)
        @scope.group(column).order(Arel.sql("count(*) DESC")).limit(limit).count.map { |key, count| Row.new(key: key.presence || "—", count: count, share: pct(count)) }
      end

      def by_user(limit: 50)
        rows = @scope.group(:user_id).order(Arel.sql("count(*) DESC")).limit(limit)
          .pluck(:user_id, Arel.sql("count(*)"), Arel.sql("count(*) FILTER (WHERE route = 'system2')"), Arel.sql("coalesce(sum(input_tokens),0)"),
            Arel.sql("coalesce(sum(output_tokens),0)"), Arel.sql("coalesce(sum(cost_micros),0)"), Arel.sql("count(*) FILTER (WHERE status = 'completed')"),
            Arel.sql("count(*) FILTER (WHERE undone)"))
        emails = User.where(id: rows.map(&:first)).pluck(:id, :email).to_h
        rows.map do |user_id, count, ai, input, output, cost, completed, undone|
          {user_id: user_id, email: emails[user_id], requests: count, system2: ai, input_tokens: input, output_tokens: output, cost_micros: cost, completed: completed, undone: undone}
        end
      end

      def errors = by(:error_code).reject { |row| row.key == "—" }

      private

      def pct(count) = total.zero? ? nil : ((count.to_i * 100.0) / total).round(1)
    end
  end
end
