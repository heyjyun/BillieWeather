-- Additive only. Splits "prove the address" from "create the account" into two steps instead of
-- one: following the emailed link now only proves ownership; the account is created later, only
-- when the registering client explicitly asks to complete the sign-up (see registration.py).
--
-- status gains 'verified': the link was used (ownership proven), but no users/teams/memberships
-- rows exist yet. 'confirmed' keeps its existing meaning ("the account was created") and its
-- existing confirmed_at column; only the step that sets it moved from verify() to complete().
--
-- verified_at   when the link was used. NULL until then; set once and never cleared.
ALTER TABLE identity.pending_registrations ADD COLUMN IF NOT EXISTS verified_at timestamptz;
ALTER TABLE identity.pending_registrations DROP CONSTRAINT IF EXISTS pending_registrations_status_check;
ALTER TABLE identity.pending_registrations ADD CONSTRAINT pending_registrations_status_check
  CHECK (status IN ('pending', 'verified', 'confirmed', 'failed', 'superseded'));
