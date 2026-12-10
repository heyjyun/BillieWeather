# 17 billie_identity_runtime has no privilege on billie_release.write_fence (CONFIRMED on a scratch cluster, medium)

File: ops/local-production/sync/fence.sql:21-22 grants USAGE/SELECT/UPDATE to billie_rails_runtime only.
Identity on Cloud Run must connect as billie_identity_runtime (identity_api/db.py:26-28) and runs
standby.check_fence (SELECT ... FOR SHARE + UPDATE) in every write transaction of failover-write mode, and
job_guard.verify_fence in the Cloud retention job. With the repo's fence.sql both raise
psycopg.errors.InsufficientPrivilege, which is neither Fenced nor Refused: every Identity write (sign-up, verify,
Google sign-in assertion, flows) answers 500 during a failover, and the retention job crashes instead of exiting 0.
Fails closed (no data written), but Identity is unusable exactly when Cloud is supposed to take writes.
Repro: t03/test_fence_grant.py applies the real fence.sql to a scratch database and calls the real check_fence /
verify_fence as each role: HEAD 1 failed (identity role), 1 passed (rails role); patched 2 passed.
The live Neon grants could not be inspected (no network). ops/local-production/tests/test_c4_copy.py:297 quotes the
live ACL line for billie_rails_runtime only, which is consistent with the grant being missing there too.
Fix: two GRANT lines for billie_identity_runtime (idempotent; fence.sql must be re-applied to Neon by the owner).

Reproduction (helper agent, preserved): `repro/agentB/t03/`. Not re-run in the pre-Fable triage.
