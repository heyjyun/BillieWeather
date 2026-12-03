require "openssl"

module Finance
  module Connect
    # MOCK PROVIDER -- NOT A REAL FINANCIAL CONNECTION. Exists only so this app's own test suite can
    # exercise the full Finance::Connect::ProviderAdapter contract end to end without a commercial
    # provider (§8.3: "no real provider path exists ... never fabricate a success"). Every value this
    # class returns is synthetic and deterministic (derived from its inputs, never random), and nothing
    # it does ever touches a network.
    #
    # This class is harmless to load, but it must never be *reachable* by a real signed-in user outside
    # this app's own tests: Finance::Connect::ProviderRegistry.registered_providers is the single gate
    # that decides whether "mock" is ever looked up, and it is empty everywhere except Rails.env.test?
    # (or the narrow in-process test-harness flag documented there). Loading this file does not, by
    # itself, make a fake connection possible.
    class MockProvider < ProviderAdapter
      def self.provider_key = "mock"

      MOCK_INSTITUTIONS = [
        {id: "mock:bank", name: "Mock Test Bank", country: "US", category: "bank"},
        {id: "mock:brokerage", name: "Mock Test Brokerage", country: "US", category: "brokerage"}
      ].freeze

      def discover_institutions(query:, country: nil, category: nil)
        MOCK_INSTITUTIONS.select do |institution|
          (query.blank? || institution[:name].downcase.include?(query.to_s.downcase)) &&
            (country.blank? || institution[:country] == country) &&
            (category.blank? || institution[:category] == category)
        end
      end

      # Deterministic: the same institution_ref + idempotency_key always yields the same session id,
      # so a retried request never starts a second flow.
      def initiate_consent(user:, institution_ref:, redirect_uri:, idempotency_key:)
        session_id = digest("session", institution_ref, idempotency_key)
        {status: "redirect", redirect_url: "#{redirect_uri}?mock_session=#{session_id}", provider_session_id: session_id, error: nil}
      end

      # Always "approves" consent -- this is a mock, it never asks a real person anything. The item id
      # is deterministic from the idempotency key so a retried callback reconnects the same item rather
      # than minting a new one.
      def handle_callback(params:, idempotency_key:)
        item_id = "mock-item-#{digest("item", idempotency_key)}"
        {status: "connected", external_item_id: item_id, access_token: "mock-access-#{digest("access", item_id)}",
         refresh_token: "mock-refresh-#{digest("refresh", item_id)}", error: nil}
      end

      # Two synthetic accounts, stable per external_item_id, so the same connection always discovers
      # the same accounts.
      def discover_accounts(external_item_id:, access_token:)
        [
          {external_account_id: "#{external_item_id}-checking", account_type: "checking", currency: "USD",
           display_name: "Mock Checking", mask: "0001"},
          {external_account_id: "#{external_item_id}-savings", account_type: "savings", currency: "USD",
           display_name: "Mock Savings", mask: "0002"}
        ]
      end

      # A single synthetic page, then done -- deterministic and idempotent: the same cursor always
      # returns the same (empty) continuation, so a retry is always safe.
      def sync_transactions(external_account_id:, access_token:, cursor: nil, idempotency_key:)
        return {transactions: [], next_cursor: cursor, has_more: false} if cursor.present?
        transactions = [
          {external_transaction_id: "#{external_account_id}-tx-1", amount: "-12.34", currency: "USD",
           description: "Mock Coffee Shop", posted_on: Date.current.iso8601},
          {external_transaction_id: "#{external_account_id}-tx-2", amount: "-56.78", currency: "USD",
           description: "Mock Grocery Store", posted_on: (Date.current - 1).iso8601}
        ]
        {transactions: transactions, next_cursor: digest("cursor", external_account_id, idempotency_key), has_more: false}
      end

      def sync_balances(external_account_id:, access_token:, idempotency_key:)
        {current_balance: "1234.56", available_balance: "1200.00", currency: "USD", as_of: Time.current.iso8601}
      end

      # HMAC-SHA256 over the raw body with the given secret, hex-encoded in the X-Mock-Signature
      # header -- a real adapter's #verify_webhook follows the same shape with that provider's actual
      # scheme. Rejects outright when no secret is configured, the same as a real provider would refuse
      # to trust an unsigned callback.
      def verify_webhook(raw_body:, headers:, secret:)
        return false if secret.to_s.empty?
        expected = OpenSSL::HMAC.hexdigest("SHA256", secret.to_s, raw_body.to_s)
        given = headers.is_a?(Hash) ? (headers["X-Mock-Signature"] || headers["x-mock-signature"]) : nil
        given.present? && ActiveSupport::SecurityUtils.secure_compare(expected, given.to_s)
      end

      # Idempotent: revoking an already-revoked (or unknown) item is still a success, never an error.
      def revoke(external_item_id:, access_token:)
        {status: "revoked", error: nil}
      end

      def reauthorize(user:, external_item_id:, redirect_uri:, idempotency_key:)
        session_id = digest("reauth", external_item_id, idempotency_key)
        {status: "redirect", redirect_url: "#{redirect_uri}?mock_session=#{session_id}", provider_session_id: session_id, error: nil}
      end

      private

      def digest(*parts)
        Digest::SHA256.hexdigest(parts.join(":"))[0, 24]
      end
    end
  end
end
