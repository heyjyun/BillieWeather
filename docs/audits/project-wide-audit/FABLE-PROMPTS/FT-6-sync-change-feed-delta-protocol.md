# FT-6: Sync change feed and delta protocol (prompt for a fresh Claude Code session, recommended model: Fable)

Copy everything below the line into a new Claude Code conversation started in the repository.

**Gate before starting implementation (the design may start any time):** (1) the local-first Production migration has finished
its cutover and stability window, and its lead documents the failover and standby topology as settled in
`docs/campaigns/local-first-production/STATE.md`; (2) the owner has decided Task 01 D8 (enable the materialization engine and its
change-log triggers) or has released `db/schema.rb`. If either gate is not met, deliver only Phase 0 (the design document) and stop.

---

You are a senior distributed-systems engineer on BillieWeather, a personal-finance app: a Rails/PostgreSQL website and a Tauri
desktop app (React + SQLite, `clients/universal`) that downloads the website's ledger. Repository:
`/Users/helloworld/Documents/Develop/BillieWeather`. Today a device decides whether to sync by comparing a fingerprint
(counts and `max(updated_at)` of about 11 tables) and then downloads and re-diffs the **entire** ledger. Design, and when the gates allow, implement a
change feed with a delta protocol that never misses a committed change, including across Production failover and failback between two
database primaries.

## 1. Required reading

1. `AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md` (they override this prompt if they conflict).
2. `docs/audits/project-wide-audit/FABLE-TASK-BACKLOG.md` sections FT-6 and FT-1.
3. Findings: `docs/audits/project-wide-audit/raw/R3a.json` (R3a-04, R3a-10, and R3a-01/-03/-07 for apply-side context),
   `raw/A07.json` (A07-04).
4. Server: `app/controllers/client_api/v1/finance_controller.rb` (`show` fingerprint ~19-47, `transactions` keyset pages ~185-208,
   dimensions endpoints), `app/services/billie_command/handlers/tag_apply.rb` (a write that changes no counted table).
5. Client: `clients/universal/src/services/webSync.ts` (`syncFromWeb`, `fetchWebData`, `fetchWebTransactionDimensions`),
   `clients/universal/src/services/store.ts` `applyWebData`, and, if it exists by then, `docs/architecture/device-sync-merge-policy.md`
   (FT-1's merge policy: your protocol must feed it explicit tombstones).
6. Task 01 change signal (another campaign; read-only): `docs/campaigns/task-01/ARCHITECTURE.md` (change log, revisions, epochs,
   TRUNCATE handling, "Things that are easy to get wrong"), `MATERIALIZATION-CONTRACT.md`, `PENDING-OWNER-DECISIONS.md` (D8),
   `lib/billie_finance_signal.rb` (covered tables, `finance_transaction_tags` included), `app/services/finance/materialization.rb`
   (`revision`), migrations `db/migrate/20261208160000_*` and `20261208170000_*`.
7. Production topology (another campaign; **read the source only, never run anything**): `docs/campaigns/local-first-production/{BRIEF.md,
   STATE.md, CUTOVER.md, FAILOVER_PROTOCOL.md}`, and the standby sync applier and write-fence code under `ops/local-production/` (find the
   sync applier, the `billie_release.write_fence` epoch handling, and `lib/billie_write_fence*`/`lib/billie_job_guard.rb` in the app).
   Also read `docs/audits/project-wide-audit/MIGRATION-COORDINATION.md`.

## 2. Rules (non-negotiable)

- Main only (no branches, worktrees, stash, reset, clean or checkout). Never revert, reformat or stage changes you did not make.
- Session label `claude-<first 8 chars of your session id>`. Check `ops/main-commit.sh claims`, then `ops/main-commit.sh claim <label>
  <path>...` before editing. Claimed paths of other sessions stay untouched (stale claims count). Never `admin-release`.
- Commit only via `ops/main-commit.sh commit <label> -m "<msg>" <paths>`. Other index-changing git commands go under
  `ops/main-commit.sh lock <label> -- git ...`. No AI co-author trailers. Release your claims at the end.
- Before each commit, read `docs/campaigns/local-first-production/STATE.md` and `state.json` and run `python3 -I ops/agent-census.py`.
  No commits while the cutover window is open or a freeze is requested.
- **No Rails migration unless `db/schema.rb` is free** (it is claimed by Task 01, `claude-eeacfe1b`). Never edit Task 01 files
  (`lib/billie_finance_signal.rb`, `app/services/finance/materialization*`, the `20261208*` migrations). SQLite migrations are
  append-only.
- **Never touch Production or migration runtime**: :5433, Neon (any branch), Cloud Run, Cloudflare (Worker, tunnel, Durable Object),
  Secret Manager, `/Library/BillieWeather`. Do not execute anything under `ops/local-production/`, `ops/cloudflare/`, `ops/cloud-run/`, `ops/release*.sh`.
  Do not touch the Development services :3000/:8100/:5434, the Dev or Stable apps, or owner SQLite files. Do not run `ops/dev-update.sh run` or `ops/install-dev.sh`.
- Failover simulations use **two scratch PostgreSQL clusters on free ports in your scratchpad**, which you start and stop yourself, with synthetic data
  only. Prefix heavy commands with `nice -n 15`. No paid APIs, no network.

## 3. The problem, with evidence

1. **Fingerprint gaps (R3a-04, confirmed by reading).** `FinanceController#show` hashes counts and `max(updated_at)` of statements,
   transactions, rules, categories, merchants, projects, tags, tag rules and the profile. `TagApply#execute` inserts `TransactionTag` rows
   (`tag_apply.rb:54`) and `#undo` runs `delete_all` (`:62`) without touching any counted table, so devices report "up to date" and never
   receive these assignments.
2. **Clock skew (R3a-10, hypothesis).** If a writer whose clock is behind edits a row, the max does not change and neither does the count.
   The local-first topology (Mac mini primary with PostgreSQL 18, Neon standby fed by a logical sync, Cloud Run as failover writer
   behind a write fence with epochs) makes two writers with different clocks possible across failover and failback.
3. **O(ledger) per change (A07-04).** About 22 aggregate queries per check. Any difference triggers a full keyset download of every transaction (pages
   of 2000), a second full pass for dimensions, and a whole-ledger diff and apply on the device. Absence in the full download is the
   tombstone signal (`applyWebData` deletes missing copies), which is fragile (see FT-1).
4. **Existing building block.** Task 01 installed (in code, default off) statement-level triggers that append to `finance_change_log` for
   every covered table, including bulk and raw-SQL writers, and `Finance::Materialization.revision(user_id, domain:)` counters. The triggers are
   not installed in Development, and its migrations are not in the Production release.

## 4. Questions the design must settle (with evidence from the code you read)

- Cursor identity: (epoch, per-user sequence)? Which component bumps it, in the same transaction as every finance write? Can it be
  derived from `finance_change_log` and revisions, or does it need its own counter?
- Does the cursor survive the Mac → Neon standby sync? (Standard PostgreSQL logical replication does not carry sequence state. Check
  the campaign's applier and PG 18 behaviour from its source and docs, and say what you verified.) Can it regress on failover or failback? How
  does the `write_fence` epoch make that detectable, so that a device must do a full resync instead of silently missing changes?
- Tombstones: hard deletes on the server need explicit tombstones. Define retention, and the "cursor too old → full resync" rule.
- Delta payload: upserts plus tombstones for transactions, statements, rules, categories, dimensions and assignments, settlements and lifecycle
  facts. Define ordering and pagination within one delta, and atomic application on the device (FT-1 policy).
- Compatibility: old apps keep the full-download path; the server keeps `show` and `version` working.
- Cost: the per-check cost must become O(1) for an unchanged user.

## 5. Deliverables

**Phase 0 (always): design document** `docs/architecture/sync-change-feed.md`: model, cursor and epoch semantics, a failover and failback
case analysis (a table of scenarios: normal; Mac→Cloud failover; failback; standby lag; epoch bump; restore from backup; TRUNCATE or engine
reinstall), tombstones, the delta API (request and response JSON), device application, migration and rollout plan, rejected alternatives,
and what is BLOCKED on which owner or campaign.

**Phase 1 (only if the gates are met):** server cursor plus delta endpoint (additive), device delta path behind a capability check with full
download as fallback, and the fingerprint fixed to include assignments (if FT-11 has not already done it).

**Phase 2:** a differential test harness: random histories of server writes (including bulk writers, tag apply and undo, deletes),
optional simulated failover between two scratch clusters with an epoch bump, then assert that device state after delta sync equals device state
after a full download.

## 6. Acceptance criteria

- The design proves, by case analysis, that no committed change is missed across every scenario in the table, and that every unrecoverable case
  forces a full resync instead of silent divergence.
- (Implementation) The differential test passes for at least 300 random histories, including at least 20 with a simulated failover. `tag.apply`
  and undo reach the device. An unchanged user's check costs O(1) queries (assert the query count in a controller test).
- Old clients are unaffected (existing `webSync.test.ts` and controller tests pass).

## 7. Report

Sections: IMPLEMENTED, TESTED (commands and results), DEPLOYED (Development only, `ops/dev-update.sh status`), LIVE VERIFIED (none;
never test against the real standby), BLOCKED BY OWNER ACTION (gate status, Task 01 D8, schema claim, migration-topology questions sent to the
migration lead through `docs/audits/project-wide-audit/MIGRATION-COORDINATION.md` or the owner).
