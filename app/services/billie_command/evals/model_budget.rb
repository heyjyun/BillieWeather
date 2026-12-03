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
        Ai::TaskUsage.summary(user, event_ids.drop(start_index)).except(:tokens)
      end
    end
  end
end
