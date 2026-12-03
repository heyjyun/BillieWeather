module Finance
  module Connect
    # Which Finance::Connect::ProviderAdapter subclasses Finance::ConnectionsController is allowed to
    # look up right now (§8.2/§8.3). This is the single gate the mock provider has to pass through --
    # Finance::Connect::MockProvider existing as a class does not make it reachable; only appearing in
    # the Hash this method returns does.
    #
    # Empty today, on purpose, everywhere except this app's own test runs: there is no real, verified,
    # authorized financial connection provider configured anywhere in this codebase (no Plaid, MX,
    # Finicity, TrueLayer, Salt Edge or direct institution API credentials exist). §8.3 requires the API
    # to say so honestly ("not_available") rather than fabricate a success, so there is nothing to
    # register in Development or Production. This is NOT an `if Rails.env.development?` convenience
    # switch -- Development has real signed-in users too (the dev-services demo account included), and
    # a fake "connected" state must never be reachable there. The only two ways "mock" can ever appear:
    #
    #   1. Rails.env.test? -- this app's own test suite (RAILS_ENV=test, a disposable test database
    #      only; see AGENTS.md "Testing without a QA environment").
    #   2. Rails.application.config.x.finance_connect_test_harness == true -- an in-process flag with
    #      no HTTP-reachable setter anywhere in this codebase (no controller, param, or header can set
    #      it). It exists only so an integration test that boots Rails outside RAILS_ENV=test can opt
    #      in explicitly from its own setup code; it defaults to nil/false (Rails' config.x returns nil
    #      for anything never assigned), so an unconfigured process never gets the mock provider.
    #
    # Adding a REAL provider later: register it here behind its own presence check on actual
    # configuration (e.g. `"plaid" => PlaidAdapter if Rails.application.credentials.dig(:finance_connect, :plaid, :client_id).present?`)
    # -- never unconditionally, and never gated on Rails.env.development? alone.
    module ProviderRegistry
      module_function

      def registered_providers
        return {}.freeze unless test_harness_active?
        {"mock" => MockProvider}.freeze
      end

      def test_harness_active?
        Rails.env.test? || Rails.application.config.x.finance_connect_test_harness == true
      end
    end
  end
end
