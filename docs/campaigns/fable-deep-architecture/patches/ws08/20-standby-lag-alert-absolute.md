# 20 Standby lag alert scales with the backed-off interval (PWA-169, CONFIRMED)

Files: `ops/local-production/agent/billie_agent/sync_sched.py`, `config.py`, new
`ops/local-production/tests/test_sync_lag_alert.py`.

`next_interval` doubles the sync interval up to `BILLIE_SYNC_MAX_INTERVAL` (6 h) while the Neon budget is above the
back-off share, and `sync-lag` fired only past 3 x the current interval, so with the cap it stayed silent for 18 h while
STATE.md/NEW_MAC.md promise RPO ≤ 30 min.

Fix: a new absolute bound `BILLIE_SYNC_LAG_ALERT_S` (default 2 h): past it `sync-lag` is critical whatever the interval;
the relative warning stays. Test: 6 h interval, last success 3 h ago, failing session: HEAD notifies nothing
(`[('sync-failed','warning'), ('neon-budget','info')]`), patched notifies `('sync-lag','critical')`; a 20 min lag at the
base interval stays quiet in both. Doc text for STATE.md D2 / NEW_MAC.md: "RPO 30 min nominal, up to 6 h while the Neon
budget back-off is active; a critical sync-lag notification fires past 2 h".
