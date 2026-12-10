-- Additive only. Registration ownership (docs/architecture/email-verification.md, "Threat model"):
-- proving that a mailbox received the email no longer authorizes whichever client started the
-- registration. A registration becomes `verified` only when the client holding the registration
-- secret itself proves control of the mailbox: either the emailed link is opened in the browser that
-- started the registration (link token + registration secret in one request), or the 8-digit code
-- from the email / link page is typed into the registering client.
--
-- verified_by    how the registering client proved the mailbox: 'link' (same browser) or 'code'.
--                NULL on every row verified before this migration: such a row was verified by a link
--                click alone, so it is treated as still pending and can never be completed without a
--                new proof (no backfill: who clicked those links is unknown).
-- client_label   coarse "<app>/<os>" description of the device that started the registration, from a
--                fixed vocabulary (identity_api/devices.py), never the raw User-Agent. The link page
--                and the email show it so the mailbox owner can tell their own attempt from someone
--                else's. NULL on older rows ("unknown device").
--
-- code_digest / code_attempts (0001) are used again: the code is derived from the link token, so each
-- new link has a new code; code_attempts counts wrong codes for the whole registration.
ALTER TABLE identity.pending_registrations
  ADD COLUMN IF NOT EXISTS verified_by varchar(8),
  ADD COLUMN IF NOT EXISTS client_label varchar(40);
ALTER TABLE identity.pending_registrations DROP CONSTRAINT IF EXISTS pending_registrations_verified_by_check;
ALTER TABLE identity.pending_registrations ADD CONSTRAINT pending_registrations_verified_by_check
  CHECK (verified_by IS NULL OR verified_by IN ('link', 'code'));
