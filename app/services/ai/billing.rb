module Ai
  # Billing provider abstraction. The default provider is inert. The test provider simulates
  # subscription transitions inside the Rails test environment without a payment service.
  module Billing
    class NoneProvider
      def key = "none"
      def charges_enabled? = false
      def checkout(user:, plan:) = raise(Error, :billing_unavailable)
      def cancel(subscription:) = subscription.cancel!
    end

    class TestProvider < NoneProvider
      Checkout = Data.define(:reference, :user_id, :plan_key)

      def key = "test"

      def checkout(user:, plan:)
        require_test_environment!
        raise Error, :billing_unavailable unless plan.active && plan.paid?
        Checkout.new(reference: "test_#{SecureRandom.hex(16)}", user_id: user.id, plan_key: plan.key)
      end

      # Simulates a verified notification for one checkout. The sequence is monotonic for the
      # simulated subscription, so a duplicate or reordered notification cannot roll it back.
      def receive(user:, checkout:, sequence:, status:, period_start:, period_end:)
        require_test_environment!
        unless checkout.is_a?(Checkout) && checkout.user_id == user.id && sequence.is_a?(Integer) && sequence.positive? &&
            Subscription::STATUSES.include?(status) && period_end > period_start
          raise Error, :invalid_result
        end
        user.with_lock do
          subscription = Subscription.find_or_initialize_by(user: user)
          if subscription.persisted? && subscription.external_reference != checkout.reference
            raise Error, :blocked_by_policy
          end
          next subscription if subscription.billing_event_sequence.to_i >= sequence
          subscription.update!(plan_key: checkout.plan_key, status: status, billing_provider: key, external_reference: checkout.reference,
            billing_event_sequence: sequence, current_period_start: period_start, current_period_end: period_end)
          subscription
        end
      end

      private

      def require_test_environment!
        raise Error, :billing_unavailable unless Rails.env.test?
      end
    end

    module_function

    def provider
      (Rails.env.test? && ENV["BILLIE_AI_BILLING_PROVIDER"] == "test") ? TestProvider.new : NoneProvider.new
    end
  end
end
