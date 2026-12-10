# 21 Campaign supervisor can start a second headless session beside a busy lead (PWA-179, CONFIRMED by test with a fake claude)

File: `ops/local-production/campaign/supervise.sh`.

Liveness is the transcript mtime only. A lead waiting on a long foreground operation writes nothing for longer than
`IDLE_MIN` (10 min), and the supervisor launches `claude -p --permission-mode auto` against the same checkout.

Fix: before launching, `operation_busy` returns busy when `$RT/BUSY` names a live pid (a lead or script writes
`echo $$ > $RT/BUSY` before a long operation; a stale pid is ignored) or a known Production operation runs from this
checkout (`BUSY_PATTERNS`, default `c4_copy|deploy_standby|release.sh deploy/install|failback|cutover|backup.py|restore.py`).
Tested with `SUPERVISOR_ONCE=1`, a fake `CLAUDE_BIN`, an empty transcript directory: live BUSY pid → HEAD launches,
patched does not; stale BUSY pid → both launch; a process named like `ops/local-production/migration/c4_copy.py` →
patched does not launch. Not covered: a lead that is merely thinking for > 10 min without any operation; the
convention to write BUSY belongs in continue-prompt.md / CUTOVER.md (migration lead).
