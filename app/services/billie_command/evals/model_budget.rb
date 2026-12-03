module BillieCommand
  module Evals
    # One local evaluation invocation. Charge each reservation against the estimate
    # ceiling, including adapter retries and repairs. Never recycle unused estimates.
    class ModelBudget
      attr_reader :reserved_micros, :event_ids, :limit_micros, :overage_micros

      def initialize(limit_micros:)
        raise ArgumentError, "a positive integer evaluation ceiling is required" unless limit_micros.is_a?(Integer) && limit_micros.positive?
        @limit_micros = limit_micros
        @reserved_micros = 0
        @event_ids = []
        @overage_micros = 0
      end

      def reserve!(cost)
        raise Ai::Error, :billing_unavailable unless cost.is_a?(Integer) && cost >= 0
        raise Ai::Error, :limit_reached if cost > limit_micros - reserved_micros - overage_micros
        @reserved_micros += cost
      end

      def settle!(reserved:, observed:)
        @overage_micros += [observed - reserved, 0].max if observed && reserved
      end

      def summary(user, start_index)
        ids = event_ids.drop(start_index)
        rows = user.ai_usage_events.where(id: ids).to_a
        known = rows.size == ids.size && rows.none? { |r| r.status == "reserved" }
        actual = known && rows.all? { |r| r.provider_attempts == 0 || (r.provider_attempts == 1 && !r.actual_cost_micros.nil?) }
        costs = rows.map do |row|
          case row.provider_attempts
          when 0 then 0
          when 1 then row.actual_cost_micros || row.estimated_cost_micros
          else row.estimated_cost_micros
          end
        end
        amount = costs.sum if known && costs.none?(&:nil?)
        attempts = rows.sum(&:provider_attempts) if known && rows.all?(&:provider_attempts)
        kind = if amount.nil?
          "unknown"
        elsif actual
          "actual"
        else
          "estimated"
        end
        {usage_events: rows.size, provider_attempts: attempts, cost_micros: amount, cost_kind: kind}
      end
    end
  end
end
