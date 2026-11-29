module Ai
  # Billing provider abstraction for BillieWeather AI plans. Only the inert provider exists: it can
  # describe plans but never starts a checkout or charges anyone. A real provider (for example
  # Stripe) must implement the same three methods and be enabled explicitly with
  # BILLIE_AI_BILLING_PROVIDER after the owner authorizes production billing.
  module Billing
    class NoneProvider
      def key = "none"
      def charges_enabled? = false
      def checkout(user:, plan:) = raise(Error, :billing_unavailable)
      def cancel(subscription:) = subscription.cancel!
    end

    PROVIDERS = {"none" => NoneProvider}.freeze

    module_function

    def provider = PROVIDERS.fetch(ENV.fetch("BILLIE_AI_BILLING_PROVIDER", "none"), NoneProvider).new
  end
end
