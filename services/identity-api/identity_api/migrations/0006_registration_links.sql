-- Additive only. One-click email verification for email/password sign-up (replaces the typed
-- 8-digit code; see docs/architecture/email-verification.md).
--
-- link_digest     HMAC-SHA256 of the single-use token in the emailed link (the token itself is
--                 never stored). Replaced on resend, so only the newest link works. Kept after
--                 use, so a second click can say "already verified" instead of "invalid".
-- confirmed_at    when the link was used and the account created (atomic with the users row).
--
-- usage_region stays NOT NULL here: '' means "choose after sign-in" and becomes a NULL region with
-- users.usage_region_pending = true (the Rails region step is the first onboarding screen).
-- identity.email_verifications keeps method 'email_code' for every emailed mailbox proof
-- (code or link), so its CHECK constraint is unchanged.
ALTER TABLE identity.pending_registrations
  ADD COLUMN IF NOT EXISTS link_digest char(64),
  ADD COLUMN IF NOT EXISTS confirmed_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS pending_registrations_link_digest
  ON identity.pending_registrations (link_digest) WHERE link_digest IS NOT NULL;
