# Current architecture of BillieWeather (as of 2026-12-10, HEAD `10176728`)

Written by `claude-b2962c5e-rep2` (Sonnet 5.5) from the campaign records, `docs/architecture/*.md`,
`docs/campaigns/local-first-production/*` and spot checks of code at HEAD. Companion: [TARGET-ARCHITECTURE.md](TARGET-ARCHITECTURE.md)
(what each subsystem is meant to become, with diagrams 2 to 4).

## How to read the status tags

| Tag | Meaning |
| --- | --- |
| EXISTING | in the code or docs at `468f69e1`, the commit the campaign started from |
| IMPLEMENTED `<sha>` | committed on local `main` today (`git log 468f69e1..HEAD`, 111 commits, nothing pushed, nothing deployed) |
| IN TREE | written and present in the working tree but **not committed** (no sha, claimed under a `claude-b2962c5e-wsNN` label; may still change). It is not on `main`. Several design documents say "implemented on `main`" for such work: the documents are ahead of Git |
| DESIGNED (doc) | specified in the named document, not implemented |
| ASSUMED | inferred or reported by another agent; not checked by this writer |

Nothing in this file was run against Production or any live service. This checkout is a clone with no Development
or Production services. Production runs on another Mac mini (release `809bbc38`, cutover 2026-12-10 00:48 UTC), which
this writer could not reach: statements about it come from `docs/campaigns/local-first-production/` (EXISTING, written by
the migration lead) and are ASSUMED to be current.

## 1. System overview

| Component | What it is | Where | Status |
| --- | --- | --- | --- |
| Rails web app | Rails monolith (Bullet Train base): website, JSON client API (`/api/client/v1`, `app/controllers/client_api/v1`), finance domain (`app/models/finance`, `app/services/finance`), Billie Command (`app/services/billie_command`), AI runtime (`app/services/ai`), Billie Credits (`app/services/billie_credits`), admin. PostgreSQL 18. `:inline` Active Job adapter in Production plus two `:async` jobs | repo root | EXISTING |
| identity-api | FastAPI service (Python, `services/identity-api`): in-app registration, email verification, Google sign-in flows, password reset, signs assertions the Rails app accepts. Own `identity` schema in the same database as Rails (Production `neondb` before cutover), migrations `identity_api/migrations/*.sql` | `services/identity-api` | EXISTING; flows changed today (see sec. 3) |
| Universal Client | TypeScript/React app (`clients/universal`) in a Tauri shell (Rust, `src-tauri`) for macOS and Windows, plus a browser build and phone shells. Local SQLite book (`src-tauri/migrations`, 39 migrations now) is the person's private ledger. Shared packages in `packages/` (finance-core, billie-commands, nl-action-engine, reporting, tax-knowledge, shared-types) | `clients/universal` | EXISTING |
| billieforecast | FastAPI forecasting service (Chronos and Prophet models); the Rails `Finance::BillieForecastClient` calls it | `billieforecast/` | EXISTING; admission control and result reuse IMPLEMENTED `03be4dcc` |
| PostgreSQL | One database per environment: Rails `public` schema, Identity `identity` schema, `billie_release` marker schema (target identity, `write_fence`), `billie_standby` on Neon | Production: PostgreSQL 18 on the Mac mini; Neon for standby and Development | EXISTING |
| Local-first Production | Mac mini runs Rails, identity-api, PostgreSQL 18 and a Mac agent under launchd (`ops/local-production/`), behind a Cloudflare Tunnel. Cloudflare Worker `billie-prod-edge` plus a Durable Object coordinator route traffic and own the writer epoch. Cloud Run (`billie-prod-rails`, `billie-prod-identity`) with Neon is the standby | Mac mini, Cloudflare, Cloud Run, Neon | EXISTING per STATE.md; ASSUMED live (cutover log, window C11 until about 2026-12-11 01:00 UTC; not LIVE VERIFIED from here) |
| Development | Latest committed `main` deployed by `ops/dev-update.sh` from a `git archive` snapshot to Rails :3000 and identity :8100 against the synthetic Neon `development` branch; Dev.app (`com.billieweather.client.dev`) built and installed on commit. Not present on this clone (`core.hooksPath` unset) | owner's development Mac | EXISTING; `dev-update` now waits under load and can be frozen `f5c7a77e` |
| Release engineering | `ops/release.sh`, `release_db.py`, `release-build.sh`, `main-commit.sh` claims and lock, git-sync, CI workflows | `ops/`, `.github/workflows` | EXISTING; hardened today (sec. 7) |
| Campaign | 12 Fable workstreams, then Opus/Sonnet/Haiku triage, with a verification lead | `docs/campaigns/fable-deep-architecture` | IMPLEMENTED (records) |

### Diagram 1: current overall system

Solid = EXISTING or committed today. Dashed = IN TREE or DESIGNED, not on `main`.

```mermaid
flowchart LR
  subgraph Devices["Devices"]
    UC["Universal Client (React, Tauri)"]
    SQ[("Local SQLite book\n39 migrations")]
    UC --- SQ
  end
  Browser["Website in a browser"]
  subgraph Edge["Cloudflare"]
    W["Worker billie-prod-edge"]
    DO["Coordinator Durable Object\nepoch, writer, lease"]
    TUN["Tunnel to the Mac"]
    W --- DO
  end
  subgraph Mac["Mac mini: local Production"]
    RL["Rails web + client API"]
    IDL["identity-api (FastAPI)"]
    PGL[("PostgreSQL 18\nrails + identity schemas")]
    AG["Mac agent: lease, fence, sync, backup, jobs"]
    FC["billieforecast (FastAPI)"]
    RL --> PGL
    IDL --> PGL
    AG --> PGL
    RL --> FC
  end
  subgraph Cloud["Standby: Cloud Run + Neon"]
    RC["Rails (Cloud Run)"]
    IDC["identity-api (Cloud Run)"]
    NEON[("Neon PostgreSQL\nstandby copy + write_fence")]
    RC --> NEON
    IDC --> NEON
  end
  subgraph Dev["Development pipeline"]
    GIT["local main"]
    DU["ops/dev-update.sh"]
    DEVS["Dev Rails :3000, identity :8100"]
    DEVDB[("Neon development branch, synthetic")]
    GIT --> DU --> DEVS --> DEVDB
  end
  UC -->|"HTTPS /api/client/v1"| W
  Browser --> W
  W -->|"normal: writer local"| TUN --> RL
  TUN --> IDL
  W -.->|"failover only"| RC
  W -.->|"failover only"| IDC
  AG <-->|"heartbeat HMAC"| DO
  AG -->|"batched applier"| NEON
  RL -->|"signed assertions"| IDL
  UC -->|"Google / registration flows"| IDL
  RL -.->|"outbox drain, change feed, restatements: IN TREE"| PGL
```

## 2. State at the campaign start (`468f69e1`) that matters for what follows

| Area | Behaviour at `468f69e1` (EXISTING) |
| --- | --- |
| Google sign-in in apps | identity finished the flow itself; the app polled with a verifier only, so a victim consenting elsewhere could hand an attacker a session (NIGHTLY F1). Rails required only a non-empty assertion `iss` |
| Email sign-up | a click on the emailed link verified and superseded registrations; the secret went to the registering client but `complete` needed only the secret |
| Irreversible account actions | a live session plus the typed email authorized account or cloud-data deletion |
| Business journal | refreshed only by `after_commit :schedule_accounting_post` on six models; `update_columns`, `update_all`, `insert_all`, `BulkInsert`, `delete_all` skipped it; nothing durable, nothing periodic (PWA-012, NIGHTLY F2) |
| Ledger lifecycle | presence, settlement and reconciliation columns written by many services; a receipt match could supersede a settled entry, reversal lost prior state, re-import revived trashed rows |
| Device sync | whole-ledger download keyed by a fingerprint (`counts + max(updated_at) + tag pairs`); merge could abort on a refund link (PWA-191), overwrite concurrent device edits (PWA-192), hard-delete edited copies (PWA-193) |
| Transfer | `transfer.ts readCloud` copied date, description, amount, category, flags; lifecycle and source currency were lost (NIGHTLY F5) |
| Budgets | name-keyed scopes and allocation lines; category rename emptied budgets, `remove!` destroyed a budget, `close_due_periods` froze `spent`/`carry_out` on the 1st (NIGHTLY F4) |
| Backup and deletion | allowlist regexes decided what backups and "delete all data" covered; a backup could be restored into another account (WS10 findings) |
| AI command | agent read-only check ran only when `route == "agent"`; a committed change could be reported as failed; no wall-clock budget across rounds; credits reaper and expiry never scheduled |
| Standby fence | Cloud Run process held the Neon `write_fence` check on write-mode requests only; GETs that write, request threads, async jobs and console writes escaped; the runtime role could move the fence row backwards (N5, N6b) |
| Performance | report export loaded the whole history in memory; receipt blobs read whole; Prophet fitted twice per view; Chronos requests queued without bound |
| Release | `release.sh` stages could run from a dirty working tree; the production migration gate failed closed after the irreversible step; `git archive | tar` flaked under `pipefail` |

## 3. What was implemented and committed today, by subsystem

Shas are from `git log 468f69e1..HEAD`. "Reviewed" means the WS file records an independent reviewer's verdict.

| Subsystem | IMPLEMENTED (committed) | Verification recorded | Not committed, so not on `main` |
| --- | --- | --- | --- |
| Identity, Google sign-in (WS01) | `75fd0e8d` device-bound flow: client holds PKCE verifier, `/flows/{id}/code` is the only path to `verified`, desktop loopback listener in Tauri, phone private-use scheme, browser cookie; legacy polling off by default (`GOOGLE_LEGACY_POLLING_FLOW=false`); identity migration `0008`. `37ab112d` Rails pins assertion `iss` | reviewed (M1, L1 fixed); identity 406 passed; Rails 35 runs 0 failures; providers MOCKED | none. Not verified: real Google account, real Tauri shell, phone path, Windows |
| Registration (WS04) | `66285ae4` registration verified only by the client holding secret plus link token or 8-digit code, identity migration `0009`; `e6dd964e` website, `42806550` app; `e681a454` `users.password_chosen_at`, `user_sessions.reauth_*`; `b40cd4a7` reauthentication before account or cloud-data deletion; `f9408598`, `52f89e97` | reviewed twice; identity 408 passed; mail MOCKED | PWA-017 durable job backend deferred |
| Journal (WS02) | `43c23437` record of the API only | none committed | **IN TREE**: outbox table `finance_journal_dirty_sources`, `JournalSource` tracking, `Outbox`, `Consistency`, jobs, rake tasks, migration `20261210020000` (not in `db/schema.rb`). The design doc `journal-consistency.md` is untracked |
| Lifecycle (WS07) | `11c47e31` `Finance::Lifecycle` (sole writer of lifecycle columns), `Finance::LedgerInvariants`, generated-sequence tests, migration `20261210070000`; `94830659` `client_request_id` on receivable payments; `aec92d62` (PWA-099), `bbb441dc` (PWA-101), `01fb7026` (PWA-046 part 1); `eb961d41` receivables use exact FX (PWA-002) | 13 of 14 lifecycle tests failed before; 15 pass after (clean export) | receivables state model, net worth subledgers, forecast fixes (sub-agent outputs, unreviewed), PWA-013 constraint (patch only) |
| Device sync (WS03) | `65318669` tag length 60 (SQLite `0038`), `11fa2dfc`, `8eddaf10`, `9e606b77`, `9374bb23` (outbox replay, held loan splits), `decf7c89` (reversal restores prior lifecycle, SQLite `0039`), `47ac267f` (trashed bank row stays trashed) | vitest; not run end to end against a live server | **IN TREE**: `webSyncApply.ts`, `webSync.ts`, `store.ts` merge rules (PWA-191/192/193/197/198), FX archive, `sync-contract.md` (untracked) |
| Transfer (WS05) | `24d730d0` record only | none | **IN TREE**: `transfer_contract.rb`, `financialTransfer.ts`, `cloudTransferRead.ts`, `cloudUpload.ts`, `transfer.ts`, official account sync; `financial-transfer-contract.md` (untracked) |
| Budgets (WS06) | `6eef3936` table `finance_budget_period_restatements` and `finance_budget_periods.basis`; `6d2c30c5` device rename/merge/delete keeps budgets; `75e74783` TypeScript engine in exact minor units | finance-core tests | **IN TREE**: Rails category reference rewrite, `BudgetRestatements`, close policy, `BudgetMaintenanceJob` changes (`budget-engine.md` sec. 9 and 10 modified, uncommitted) |
| Standby / local production (WS08) | `cb16a715` default-deny write fence: standby process is read-only unless the context holds an epoch, every HTTP method carries the epoch, async jobs carry the request epoch, streamed bodies scoped, job lease re-read at BEGIN, empty lease file refuses; `a632e7c1` legacy backup checks decryption first | Rails fence tests 71 runs 0 failures; `two_cluster_sim.py` 19 scenarios (14 PASS, 5 BOUNDARY) reported by the Fable agent, not re-run against the final series | patches 01 to 22 under `patches/ws08/` (for the migration lead, nothing applied) |
| AI command and credits (WS09) | `c0ebef3c` migration (`origin`, `interpretation` on `billie_command_requests`); `48032c45`, `336c0e21`, `4f7195b9` credits (revocation with open holds, idempotent maintenance run, metering exactly once); `f1e44cc2` open-access window capped at 14 days; `07b83a2c` desktop retries a lost reply with the same request id | credits suites; mocked providers | **IN TREE**: the code that uses the new columns (`gateway.rb` origin check, `Ai::Deadline`, in-flight Ask Billie marker, commentary allowlist). At HEAD the migration exists without its consumer |
| Data lifecycle (WS10) | `dd903ea9` one client manifest (`dataManifest.ts`) decides backup, restore, deletion and ownership for every SQLite table and settings key; backup format 2; owner digest blocks restoring another account's book; `4599f1d8` privacy-policy proposal (not applied) | 6 failing-before tests fixed (E1 to E6) | **IN TREE**: Rails manifest `config/data_lifecycle.yml`, native snapshot deletion (`snapshot.rs`), `data-lifecycle.md` (untracked) |
| Performance (WS11) | `03be4dcc` forecast gate; `3d1818f9` Prophet cache by digest; `53de9713` forecast snapshot cap and pruning; `5a135c29` receipt streaming with ETag and ranges; `824f9c7d` two foreign-key indexes | measurements in WS11 (report export 20k rows +143 MB before) | report export keyset batching: IN TREE |
| Release / CI (WS12) | `24e2a292` stages run from a verified export; `85fe44a1` migration gate journal and resume; `5f7d0016` archive-to-file; `f5c7a77e` dev-update load guard; `adafea7e`, `32626c1c`, `4ffe8524`, `f888d8ad` CI pinning, read-only tokens, Brakeman baseline; `3975e550` skipped-test list; `6118abb6`, `36dc80ac`, `b7f12f57`, `fe2b88b8` coordination hooks | ops 267 passed; cloudflare 68 passed, 1 skipped; cargo | removal of ten unused workflows is a patch only (owner decision O6) |
| Out of scope / low | `24bb221f`, `71a20a51`, `935a28af`, `7aa3b8f2`, `337583ab`, `ce51f6be` (OOS); `03f9ba9e`, `384746db`, `5e72e57b` (LOW) | tests per record | |

## 4. Local-first Production and cloud standby, as it runs now

Source: `docs/campaigns/local-first-production/{STATE,FAILOVER_PROTOCOL,MAC_AGENT,RUNTIME}.md` (EXISTING), the fence
contract `docs/architecture/FAILOVER_WRITE_INVARIANTS.md` (IMPLEMENTED `cb16a715` for the application half). Live state is ASSUMED.

| Element | Behaviour |
| --- | --- |
| Writer epoch | One Durable Object record `{epoch, writer: local\|cloud\|none, mode, lease_expires, last_local_commit_lsn, neon_applied_lsn, sealed, incident...}`. Each transition increments `epoch` with compare-and-swap. Modes: `normal`, `failover-readonly`, `failover-write`, `failback`. Starts at epoch 1, writer local (EXISTING) |
| Lease | Coordinator lease 90 s; Mac agent heartbeats every 20 s, safety 10 s, fence lead 15 s, so about 65 s of failed heartbeats closes the local fence (EXISTING; derived from constants, not drilled) |
| Local fence | `fence.py`: `ALTER SYSTEM SET default_transaction_read_only = on`, reload, `pg_terminate_backend` for every earlier non-superuser backend. A session can override it (`SET TRANSACTION READ WRITE`; boundary L7); the epoch gate `assert_write_epoch` is called by nothing (L8); PostgreSQL is writable after an unclean stop until the agent runs (L9) (EXISTING, observed in simulation) |
| Promotion of Cloud | Only when lease expired plus 30 s, a sealed report exists, Neon attests `applied_lsn >= seal`, no open incident, `standby_schema_ok`, local still unable to serve. A crashed Mac sends no seal, so Cloud stays read-only (EXISTING design, "not LIVE VERIFIED") |
| Replication to Neon | Publication and slot `billie_neon_standby` on the Mac, an applier (`neon_sync.py`) writes batches to Neon every 30 minutes (RPO about the batch interval, PWA-169). The applier locks `billie_standby.sync_state` then `billie_release.write_fence FOR UPDATE`, so a Cloud promotion either waits for a batch or the batch never starts. Compensating sync pushes up to the seal LSN only (EXISTING) |
| Fence on Neon | `billie_release.write_fence (epoch, writer)`. Every Cloud write transaction takes `FOR SHARE` and compares epoch and writer. Today (IMPLEMENTED `cb16a715`): a standby process (`BILLIE_STANDBY_ROLE=standby`) is `default_deny`, so a context without an epoch gets `SET TRANSACTION READ ONLY` after BEGIN and an autocommit write raises before it is sent. Database-level hardening (monotonic trigger, read-only role default) is only a patch: DESIGNED (`patches/ws08/01*`) |
| Cloudflare routing | Worker caches the coordinator's decision 5 s, routes `api.`, `id.` and apex to the tunnel origins (writer local) or Cloud Run (failover). Control API `/__billie/edge/v1/`. Legacy mode proxies to Cloud Run; partial configuration returns 503 (EXISTING) |
| Jobs | Mac jobs run under a signed lease file (`BillieJobGuard`), re-read at BEGIN and before COMMIT (IMPLEMENTED `cb16a715`); Cloud Scheduler jobs for fx, identity-retention, privacy-retention are PAUSED while the Mac owns writes (ASSUMED from STATE.md) |
| Backups | Encrypted, restore-verified dumps, offsite copy; legacy daily backup now checks it can decrypt (`a632e7c1`). GPG secret key escrow is an open owner item (PWA-166) |
| Not decided | Lease length and hysteresis (PWA-170), off-machine alerting (PWA-168), bound on fenced transaction time (PWA-015): reserved for Fable |

### Diagram 5: local Production and cloud standby as it runs now

```mermaid
flowchart TB
  C["Clients: apps and browsers"] --> W["Cloudflare Worker billie-prod-edge\ncaches decision 5 s"]
  W <--> DO["Coordinator DO\nepoch 1, writer local, mode normal\nlease 90 s, compare-and-swap on epoch"]
  W -->|"writer = local"| T["Tunnel + Access token + origin guard"]
  T --> R["Rails + identity on the Mac\nsession default: read-only unless gate open"]
  R --> PG[("PostgreSQL 18, Mac\nfence = default_transaction_read_only")]
  AG["Mac agent\nlease thread, watchdog child, scheduler"] -->|"heartbeat every 20 s: HMAC, LSNs, health"| DO
  DO -->|"lease granted / sealed / mode"| AG
  AG -->|"open gate: ALTER SYSTEM ... off"| PG
  AG -.->|"lease lost: close gate, terminate backends"| PG
  PG -->|"publication + slot billie_neon_standby"| AP["neon_sync applier, batch about 30 min"]
  AP -->|"one transaction: lock sync_state, lock write_fence FOR UPDATE, apply, advance slot"| N[("Neon: standby copy\nbillie_release.write_fence epoch, writer")]
  AP -->|"neon-report: applied_lsn, fence epoch"| DO
  W -.->|"failover-write only: writer = cloud, after seal and applied_lsn >= seal"| CR["Cloud Run Rails + identity\nBILLIE_STANDBY_ROLE=standby"]
  CR -->|"each write transaction: BEGIN, FOR SHARE on write_fence, compare epoch; default deny without epoch"| N
  AG -->|"failback: bump Neon fence, replay Neon to local, recreate slot"| N
```

Failure semantics in one table (EXISTING design, ASSUMED live, no drill run):

| Event | Result |
| --- | --- |
| Mac crashes | No seal, so Cloud stays read-only; no data loss claimed beyond the batch interval; owner restarts and unlocks FileVault (PWA-167) |
| Home internet or Cloudflare down | Local fence closes after about 65 s and terminates backends; Cloud cannot be promoted either (no second control path) |
| Mac up but unhealthy 5 minutes | `failover-readonly`, compensating sync to the seal, then promotion if every condition holds |
| Mac recovers during failover-write | 60 s healthy leads to `failback`: Cloud fenced, Neon replayed to local, then `reconciled` returns `normal` |

## 5. Financial data consistency and sync flows, as they run at HEAD

| Flow | Path at HEAD | Atomicity and gaps |
| --- | --- | --- |
| Ledger write (website) | Controller or service writes `finance_transactions` through `Finance::Ledger`, `ReceiptReconciler`, `Settlements::*`, `Statement` imports. Lifecycle columns now change only through `Finance::Lifecycle` (IMPLEMENTED `11c47e31`; a static scan test fails if another file writes them) | One PostgreSQL transaction per operation. `LedgerInvariants` checks 17 invariant codes |
| Journal posting | Business book only. `after_commit :schedule_accounting_post` on six models enqueues `AccountingPostJob`, which posts idempotently by source fingerprint (EXISTING). Callback-free writes still skip it at HEAD. The marker outbox that covers them is IN TREE | Gap at HEAD: stale journal after bulk paths; `ReconcileBookJob` only on switch to Business |
| Device ledger | Device writes SQLite locally. Private-book journal `local_journal_entries` reconciles by comparing the whole book with its sources on each run (EXISTING, needs no trigger) | single SQLite transaction per command; native cap `MAX_STATEMENTS = 100_000` |
| Website to device sync | `syncFromWeb`: compare fingerprint; if changed download whole ledger in keyset pages of 2,000; merge `applyWebData` in a single batch (EXISTING). Rewritten merge `webSyncApply.ts` is IN TREE | Gap at HEAD: PWA-191/192/193/197/198, fingerprint blind to clock skew (PWA-200) |
| Device to website | No replication. Explicit commands each with an idempotency rule: shared classification outbox (replay contract tests `11fa2dfc`, conflict handling `8eddaf10`), settlement and recurring match commands (`9e606b77`), loan splits held on failure (`9374bb23`), Billie Command interpret retry with same request id (`07b83a2c`) | at-least-once with server idempotency keys |
| Cloud/local transfer | `transfer.ts` reads cloud rows and writes a local statement, or `cloudUpload.ts` posts a statement to `create_statement`. Version 1 drops lifecycle and source currency at HEAD; version 2 is IN TREE | |
| Backup (device) | Manifest-driven (`dataManifest.ts`, IMPLEMENTED `dd903ea9`); backup format 2 names its account; older builds read unknown tables as "made by a newer version" | restore refuses another account's book |
| Backup (server) | Local Production: encrypted, restore-verified dump, offsite; Neon applier copies to standby | RPO 30 minutes to 6 hours depending on back-off (PWA-169) |
| Credits | Ledger of grants, holds, spends in `billie_credits_*`; `Metering.with_hold` charges once per request key (IMPLEMENTED `4f7195b9`); reaper and expiry exist as `Maintenance` but are not scheduled; feature is off in Production (EXISTING) | |

### Diagram 6: financial data consistency and sync flows (state at HEAD plus IN TREE parts)

```mermaid
flowchart LR
  subgraph Cloud["Rails and PostgreSQL"]
    API["Controllers and services\nLedger, ReceiptReconciler, Settlements, imports"]
    LC["Finance::Lifecycle\nsole writer of lifecycle columns\nIMPLEMENTED 11c47e31"]
    TX[("finance_transactions\nsettlements, links")]
    INV["LedgerInvariants, 17 codes"]
    AFT["after_commit\nschedule_accounting_post\nsix models: EXISTING"]
    POST["AccountingPostJob / Poster\nidempotent by source fingerprint"]
    JR[("journal entries, lines")]
    OB[("dirty-source outbox\nIN TREE, migration 020000 not committed")]
    SW["sweep + audit rake\nIN TREE, not scheduled"]
    FEED["change feed and sequence\nDESIGNED sync-contract sec. 9"]
    API --> LC --> TX
    LC --> INV
    TX --> AFT --> POST --> JR
    TX -.->|"marker in writer transaction"| OB
    OB -.-> POST
    SW -.-> OB
    TX -.-> FEED
  end
  subgraph Device["Device: Universal Client"]
    SQL[("SQLite book\nweb copies remote_id set, device entries remote_id null")]
    MAN["dataManifest\nbackup, restore, delete, ownership\nIMPLEMENTED dd903ea9"]
    OUT["Outboxes: classification, settlements, loan splits, commands"]
    LJ["local_journal_entries\nreconciled by full compare"]
    SQL --- MAN
    SQL --- LJ
    OUT --> SQL
  end
  API -->|"GET /finance: fingerprint"| DL["syncFromWeb: whole-ledger download, keyset pages 2000"]
  DL -->|"applyWebData single batch: EXISTING; webSyncApply.ts IN TREE"| SQL
  OUT -->|"idempotent commands: request ids, 8eddaf10, 9e606b77, 9374bb23"| API
  SQL -->|"transfer v1: lifecycle and FX lost; v2 IN TREE"| API
  API -->|"transfer read, v1"| SQL
  subgraph Backup["Backup and standby"]
    BK["Device backup format 2 + server dumps"]
    PUB["Local PG to Neon applier batches"]
  end
  SQL --> BK
  TX --> PUB
```

## 6. Open uncertainty about this document

| Item | Status |
| --- | --- |
| That the Mac mini Production matches STATE.md (epoch 1, writer local, Worker `bf8a80cd`, release `809bbc38`) | ASSUMED; could not be reached |
| Commits and claims on the Production Mac's checkout (Task 01: `fx/ledger_values.rb`, `account_facts`, materialization, `db/schema.rb` claims) | unknown; documented as a conflict in `CONFLICT-REGISTER.md` part B |
| IN TREE items | present in the working tree at the time of writing (about 14:50 CST, 93 untracked and 141 modified paths); other agents may commit, change or revert them |
| Test counts quoted | taken from WS files and `PRE-FABLE-VERIFICATION.md`; not re-run |

## 7. Release engineering and verification at HEAD

| Item | Status |
| --- | --- |
| Stages run from a pinned `git archive` export verified blob by blob; dirty-tooling bypass removed (`24e2a292`); archive written to a file before extraction (`5f7d0016`) | IMPLEMENTED |
| Production migration gate: journal, restore point taken once, growth versus loss, resume after the irreversible step (`85fe44a1`) | IMPLEMENTED |
| Dev-update waits above 1.5x core load or under 10 percent free memory, 30 minute re-check then defer, `freeze`/`unfreeze` (`f5c7a77e`) | IMPLEMENTED |
| CI: ops tests on every push (`adafea7e`), actions pinned and tokens read-only (`32626c1c`, `4ffe8524`), Brakeman baseline fails on new warnings (`f888d8ad`), skipped-test list and `BILLIE_REQUIRE_REAL_OCR=1` (`3975e550`) | IMPLEMENTED |
| `main-commit.sh`: kernel lock, normalised claim paths (`6118abb6`, `36dc80ac`); secret guard fails closed (`b7f12f57`) | IMPLEMENTED |
| Pre-Fable verification of the day's commits in clean exports (`PRE-FABLE-VERIFICATION.md`; defects VL2-1 to VL2-11, VL2-1 fixed `384746db`, VL2-10 PWA-101 still open) | IMPLEMENTED (records) |
