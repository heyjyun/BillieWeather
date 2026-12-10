-- A confirmation purpose is chosen at the start of a device-bound Google flow.
-- Existing OAuth flows retain ordinary sign-in and registration behavior.
ALTER TABLE identity.oauth_flows ADD COLUMN IF NOT EXISTS reauth_purpose varchar(32)
  CHECK (reauth_purpose IS NULL OR (reauth_purpose = 'financial_data_deletion' AND delivery IN ('loopback', 'app')));
