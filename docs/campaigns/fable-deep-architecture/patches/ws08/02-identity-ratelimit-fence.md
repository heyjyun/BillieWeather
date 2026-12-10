# 02 Identity rate-limit writes bypass the write fence and the job guard (PWA-223, CONFIRMED)

Files: `services/identity-api/identity_api/ratelimit.py` (claimed by WS01 in this campaign), `tests/test_ratelimit.py`
(the `BrokenDb` double gains `transaction()`, modelled on `Database.transaction()`; assertions unchanged), new
`tests/test_ratelimit_fence.py`.

`PostgresRateLimiter.hit` and `cleanup` wrote `identity.rate_limit_windows` on bare autocommit pool connections, outside
`Database.transaction()`. Every state-changing endpoint calls the limiter before its first fenced transaction, so a
Cloud instance that no longer owns writes (stale epoch after failback) still committed limiter rows on Neon, and the
retention job (`maintenance.py` `while limiter.cleanup()`) kept deleting after its lease/fence was gone and reported
success. Not financial data, but writes by a non-owner.

Fix: both run in `Database.transaction()`; `Fenced`, `job_guard.Refused` and `ReadOnlySqlTransaction` pass through
(503 `write_fenced` / `standby_readonly`, handled in `main.py`); `cleanup` stays best effort for web requests and raises
`Refused` in a job. Readonly mode is unaffected: the only GET that calls the limiter (`/v1/google/callback`) is in
`WRITING_GETS` and refused before it. Cost: BEGIN/COMMIT per hit (plus the fence row read in failover-write).

Verified (pre-Fable triage, clean `git archive` export, database `bw_identity_fd08_test`): HEAD 3 failed / 1 passed,
patched 4 passed; full identity suite with the patch: see WS08.md "Tests run".
