module Finance
  module Connect
    # The provider-independent contract every financial connection provider adapter implements (§8.2).
    # This is the ONLY thing Finance::ConnectionsController and Finance::InstitutionConnection know
    # about a provider -- nothing here, or in any caller, references a specific vendor's SDK, request
    # shape, or error type. That is deliberate on two fronts:
    #
    #   1. "Provider" is read broadly: a bank, a card issuer, a brokerage, an investment platform, a
    #      digital wallet, a loan provider, a business financial institution, or an aggregator in front
    #      of any of those (Plaid, MX, Finicity, TrueLayer, Salt Edge, ...), or a direct institution API.
    #      A future adapter for any of them is a new subclass of this file plus a registry entry
    #      (Finance::Connect::ProviderRegistry) -- it never requires touching the model, controller, or
    #      any other adapter.
    #   2. This contract is written so it survives a future backend migration from Rails to Python
    #      unchanged: every method takes and returns plain Hashes/Arrays/Strings (JSON-shaped values),
    #      never an ActiveRecord object, a Rails framework class, or anything Ruby-specific. A Python
    #      reimplementation can follow this same method list and the same input/output shapes.
    #
    # Every subclass must set its own `provider_key` (a short, stable, lowercase string -- the same
    # string stored in finance_institution_connections.provider_key and looked up in
    # Finance::Connect::ProviderRegistry.registered_providers). No method here has a real
    # implementation: calling one directly on this base class is a programming error, not a runtime
    # condition a caller should rescue.
    class ProviderAdapter
      class << self
        # A short, stable, lowercase identifier for this provider (e.g. "plaid", "mock"). Every
        # subclass must override this.
        def provider_key
          raise NotImplementedError, "#{self} must define .provider_key"
        end
      end

      # `connection` is the Finance::InstitutionConnection this adapter instance acts on, when one
      # already exists (disconnect, reauthorize, sync, callback). It is nil for the very first call
      # (discover_institutions, the initial initiate_consent) before any connection row exists.
      def initialize(connection: nil)
        @connection = connection
      end

      # Institution discovery (§8.1/§8.2): institutions this provider can connect to, independent of
      # Finance::InstitutionDomain (the registry Finance::InstitutionSearch already reuses for display
      # and search). A real provider adapter would use this to say which of the registry's institutions
      # it can actually reach today.
      #   query:    free-text search string, may be blank
      #   country:  ISO-3166-1 alpha-2 country code, or nil for unconstrained
      #   category: an Finance::InstitutionDomain institution_type, or nil for unconstrained
      # Returns: Array<Hash{id:, name:, country:, category:}>
      def discover_institutions(query:, country: nil, category: nil)
        raise NotImplementedError, "#{self.class} must implement #discover_institutions"
      end

      # Consent initiation (§8.2): begins the provider's consent/authorization flow for one
      # institution. Never collects a bank login credential itself (§8.3) -- a real provider either
      # hands back a redirect URL to its own hosted consent page, or a token a client-side SDK uses to
      # open one; this app never sees a password.
      #   user:             the app's own User initiating the connection
      #   institution_ref:  the id shape Finance::InstitutionSearch::Result#id returns ("cmb", "user:42")
      #   redirect_uri:     where the provider should send the person back after consent
      #   idempotency_key:  caller-supplied; the same key retried must not start a second consent flow
      #                      or create a second pending connection
      # Returns: Hash{status: "redirect"|"not_available", redirect_url:, provider_session_id:, error:}
      def initiate_consent(user:, institution_ref:, redirect_uri:, idempotency_key:)
        raise NotImplementedError, "#{self.class} must implement #initiate_consent"
      end

      # Authorization callback handling (§8.2/§8.4): the provider (or a client relaying the provider's
      # redirect) calls back after the person approves or denies consent. The caller MUST have already
      # called #verify_webhook on the raw request and refused anything that failed before this method
      # ever sees `params` -- this method trusts its input.
      #   params:          the callback's own parameters/payload, already verified
      #   idempotency_key: caller-supplied; the same key retried must not connect twice
      # Returns: Hash{status: "connected"|"error", external_item_id:, access_token:, refresh_token:, error:}
      def handle_callback(params:, idempotency_key:)
        raise NotImplementedError, "#{self.class} must implement #handle_callback"
      end

      # Account discovery (§8.2): accounts visible under a connected item, read-only (§8.4 -- never a
      # payment instrument or anything that can move money).
      #   external_item_id: the provider's id for the connection, from #handle_callback
      #   access_token:     the credential #handle_callback returned
      # Returns: Array<Hash{external_account_id:, account_type:, currency:, display_name:, mask:}>
      def discover_accounts(external_item_id:, access_token:)
        raise NotImplementedError, "#{self.class} must implement #discover_accounts"
      end

      # Transaction synchronization (§8.2), incremental via an opaque cursor -- never a full re-fetch.
      #   external_account_id: one account from #discover_accounts
      #   access_token:        the connection's credential
      #   cursor:               opaque string from a previous call's next_cursor, or nil for the first sync
      #   idempotency_key:      caller-supplied; retrying with the same key and cursor must return the
      #                         same page rather than advance twice
      # Returns: Hash{transactions: Array<Hash>, next_cursor:, has_more:}
      def sync_transactions(external_account_id:, access_token:, idempotency_key:, cursor: nil)
        raise NotImplementedError, "#{self.class} must implement #sync_transactions"
      end

      # Balance synchronization (§8.2), read-only.
      #   external_account_id, access_token: as above
      #   idempotency_key: caller-supplied; retrying must not double-count or double-report anything
      # Returns: Hash{current_balance:, available_balance:, currency:, as_of:}
      def sync_balances(external_account_id:, access_token:, idempotency_key:)
        raise NotImplementedError, "#{self.class} must implement #sync_balances"
      end

      # Secure callback validation (§8.4): verifies a webhook/callback's signature before any of its
      # payload is trusted. Every real provider adapter MUST implement this with that provider's actual
      # signing scheme (HMAC-SHA256 over the raw body, a provider-specific header, etc) -- this is the
      # one call every caller makes before #handle_callback, never after.
      #   raw_body: the exact bytes the provider sent (not a reparsed/reserialized copy)
      #   headers:  the request's headers, as a Hash (string keys)
      #   secret:   this connection's (or provider's) webhook signing secret
      # Returns: true if the signature is valid, false otherwise -- never raises for a bad signature.
      def verify_webhook(raw_body:, headers:, secret:)
        raise NotImplementedError, "#{self.class} must implement #verify_webhook"
      end

      # Consent revocation (§8.4): ends the provider-side grant so its tokens stop working. Idempotent:
      # calling this twice on an already-revoked item must not raise.
      #   external_item_id, access_token: as above
      # Returns: Hash{status: "revoked"|"error", error:}
      def revoke(external_item_id:, access_token:)
        raise NotImplementedError, "#{self.class} must implement #revoke"
      end

      # Reauthorization (§8.2): begins a new consent flow for an existing connection whose token has
      # expired or was invalidated on the provider's side. Same input/output shape as #initiate_consent.
      #   idempotency_key: caller-supplied; retrying must not start two reauthorization flows
      def reauthorize(user:, external_item_id:, redirect_uri:, idempotency_key:)
        raise NotImplementedError, "#{self.class} must implement #reauthorize"
      end
    end
  end
end
