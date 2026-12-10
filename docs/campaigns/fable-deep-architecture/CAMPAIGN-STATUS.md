# Campaign status: Fable deep architecture, security and financial integrity

Lead `claude-b2962c5e` (Fable 5.2). Update at every milestone.

## State at 2026-12-10 12:00 CST: workstreams launching

- Start: `468f69e1` on `main`, clean tree except the untracked `NIGHTLY_REVIEW.md`, no claims.
- `origin/main` is 51 commits behind local, 0 ahead (fetched 2026-12-10 11:55 CST). Nothing pushed.
- This clone has no hooks enabled and no Development services: commits here build and deploy nothing.
- Production is on the other Mac mini (release `809bbc38`, C11 stability window). Not reachable, not touched.
- Toolchain: Ruby 4.0.10 (mise), Node 24.24.0 (borrowed binary, see AGENT-BRIEF.md), PostgreSQL 18 on :5432,
  uv. No Rust toolchain yet (WS12 installs an isolated one).

## Workstreams

| WS | Topic | Priority | Status | Record |
| --- | --- | --- | --- | --- |
| 01 | Google OAuth binding | P0 | launched | workstreams/WS01.md |
| 02 | Journal consistency engine | P0 | launched | workstreams/WS02.md |
| 03 | Client sync and conflicts | P0 | launched | workstreams/WS03.md |
| 04 | Registration and credential lifecycle | P0 | launched | workstreams/WS04.md |
| 05 | Cloud/local transfer contract | P0 | launched | workstreams/WS05.md |
| 06 | Budget integrity and rollover | P1 | launched | workstreams/WS06.md |
| 07 | Lifecycle, settlement, invariants | P1 | launched | workstreams/WS07.md |
| 08 | Local production, standby, failover | P0 | launched | workstreams/WS08.md |
| 09 | AI command and credits accounting | P1 | launched | workstreams/WS09.md |
| 10 | Data ownership, backup, deletion | P1 | launched | workstreams/WS10.md |
| 11 | Performance and concurrency | P1 | launched | workstreams/WS11.md |
| 12 | Release engineering and test reliability | P1 | launched | workstreams/WS12.md |
| CO | Coordination agent | - | launched | DEPENDENCY-GRAPH.md, CONFLICT-REGISTER.md, TASK-REGISTRY.json |
| VL | Independent verification lead | - | launched (baseline) | VERIFICATION-REPORT.md |
