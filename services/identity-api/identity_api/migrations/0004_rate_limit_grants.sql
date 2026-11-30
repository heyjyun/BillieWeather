-- Additive only. The Identity runtime role uses the shared rate-limit windows from 0003 (upsert, read,
-- and the bounded cleanup, which needs UPDATE for FOR UPDATE SKIP LOCKED). Granted here so the
-- privilege arrives atomically with the approved migration on databases where the role exists;
-- where it does not exist yet, ops/neon-release-provision.sql grants it when the role is created.
DO $grant$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'billie_identity_runtime') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON identity.rate_limit_windows TO billie_identity_runtime;
  END IF;
END
$grant$;
