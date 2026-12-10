-- Additive only. Binds a Google flow to the client that started it (nightly review F1,
-- docs/architecture/google-sign-in-binding.md).
--
-- delivery: how the authorization code reaches the client that holds the PKCE verifier.
--   legacy   : the pre-binding flow (this service exchanged the code in the callback and the app polled).
--              Rows created before this migration are legacy. Served only while GOOGLE_LEGACY_POLLING_FLOW=true.
--   loopback : the callback redirects the browser to http://127.0.0.1:<loopback_port> on the same computer (RFC 8252 7.3).
--   app      : the callback hands the code to the app through its private-use URI scheme (RFC 8252 7.1).
--   browser  : the web client; the browser that began the flow holds a cookie (browser_digest is its keyed
--              digest) and the callback returns the code only to that browser, at return_to.
-- code_redeemed_at: the authorization code was presented once with the verifier; a second presentation is refused.
ALTER TABLE identity.oauth_flows
  ADD COLUMN IF NOT EXISTS delivery varchar(16) NOT NULL DEFAULT 'legacy'
    CHECK (delivery IN ('legacy', 'loopback', 'app', 'browser')),
  ADD COLUMN IF NOT EXISTS loopback_port integer CHECK (loopback_port IS NULL OR loopback_port BETWEEN 1024 AND 65535),
  ADD COLUMN IF NOT EXISTS return_to varchar(512),
  ADD COLUMN IF NOT EXISTS browser_digest char(64),
  ADD COLUMN IF NOT EXISTS code_redeemed_at timestamptz;
