-- Additive only. Shared per-IP / per-address request windows, so the limits in ratelimit.py hold
-- across every Identity instance instead of per process.
--
-- One row per (limit, key). The key is never stored: key_digest is HMAC-SHA-256 over the limit name
-- and the raw IP address or normalized email, under the service's TOKEN_HMAC_KEY. Rows carry the
-- hit count of the current fixed window and of the window before it (sliding-window estimate).
-- A row is meaningless after expires_at (end of the following window) and is removed by the
-- service's bounded cleanup.
CREATE TABLE IF NOT EXISTS identity.rate_limit_windows (
  limit_name varchar(32) NOT NULL CHECK (limit_name <> ''),
  key_digest bytea NOT NULL CHECK (octet_length(key_digest) = 32),
  window_index bigint NOT NULL,
  current_count integer NOT NULL CHECK (current_count >= 0),
  previous_count integer NOT NULL CHECK (previous_count >= 0),
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (limit_name, key_digest)
);
CREATE INDEX IF NOT EXISTS rate_limit_windows_expires_at ON identity.rate_limit_windows (expires_at);
