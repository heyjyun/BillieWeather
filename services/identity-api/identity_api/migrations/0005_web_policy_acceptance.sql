-- The pending row already timestamps submission. Retain that date and the document
-- digest on the verified account when the mailbox proof succeeds.
ALTER TABLE identity.pending_registrations ADD COLUMN accepted_policy_version varchar(64);
ALTER TABLE identity.email_verifications ADD COLUMN accepted_policy_version varchar(64),
  ADD COLUMN policy_accepted_at timestamptz;
