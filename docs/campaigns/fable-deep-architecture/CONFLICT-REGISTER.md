# Conflict register: Fable deep architecture campaign

> **RESOURCE ALERT (coordination pass 2, 2026-12-10 13:57 CST):** load averages 39.7 / 47.3 / 59.1 on 12 cores (threshold 20, above it for at least 50 minutes), swap 4405 of 6144 MB, 50 ruby/pytest/vitest/cargo processes, 3 test slots held. Sub-leads should cap concurrent heavy suites (fewer helpers) until load falls below 20. Reported to the lead.

Maintained by the coordination agent (`claude-b2962c5e-coord`). Part A and part B are written from repository
records only: nothing on the Production Mac, GitHub settings or any live service was inspected, and `git fetch` was
last run by the lead at 2026-12-10 11:55 CST. Part C is refreshed on every coordination pass.

## Handoff to the next coordinator (written 2026-12-10 12:30 CST by `claude-b2962c5e-coord`, model `claude-fable-5-2`)

Coordination moves to a Sonnet agent under the owner's amendment of rule 10 (AGENT-BRIEF.md, `350aa69a`). The Fable
coordinator did pass 0 and pass 1 and released its claims. Take a label of your own, claim the five coordination
files (`TASK-REGISTRY.json`, `DEPENDENCY-GRAPH.md`, `CONFLICT-REGISTER.md`, `ARCHITECTURE-DECISIONS.md`,
`workstreams/ASSIGNMENTS.md`) and continue here.

**How a pass is run** (read-only except for these five files; about 10 minutes):

1. `ops/main-commit.sh claims`, `git status --short`, `git log --oneline <HEAD of the last pass>..HEAD`.
2. For every uncommitted path, find the claim that covers it (exact path or a claimed parent directory). A path
   under no claim is a finding: name the probable owner from the file name, never touch the file.
3. Hotspots: note who holds each and for how long (claim timestamp against `date`). Hotspots: `db/schema.rb`,
   `db/migrate/`, `clients/universal/src-tauri/migrations`, the identity-api `migrations/`, `main.py`, `config.py`,
   `accounts.py`, `schema.py`; `lib/billie_finance_signal.rb`; `category.rb`, `ledger.rb`, `receipt_reconciler.rb`,
   `statement.rb`, `import_plan.rb`, `cash_flow_forecast.rb`, `client_api/v1/finance_controller.rb`;
   client `store.ts`, `ledger.ts`, `webSync*.ts`, `useFinance.tsx`, `backup.ts`; `docs/operations/SCHEDULED_JOBS.md`.
   More than about 30 minutes on one of these while another WS file lists a need for it is a conflict row.
4. Migrations: `ls db/migrate | cut -c1-14 | sort | uniq -d` (must be empty); each new Rails file's prefix must be
   `202612100NN` of its own workstream; duplicate numbers in the SQLite and identity directories; `db/schema.rb`
   `version:` must be the highest timestamp present; an untracked migration whose owner does not hold `db/schema.rb`
   is waiting its turn (fine) or forgotten (ask through this register).
5. Read each `workstreams/WSNN.md`: "Needs from other workstreams", "Architecture decisions", contracts, "Owner
   decisions". Add needs to the table below, decisions to ARCHITECTURE-DECISIONS.md. Check each published contract
   against what the consumers' files say (DEPENDENCY-GRAPH.md §1 lists who consumes what).
6. Check that no commit touched another campaign's paths (part A, X-3):
   `git diff --name-only <last pass>..HEAD -- ops/local-production ops/cloudflare ops/cloud-run docs/campaigns/local-first-production docs/campaigns/task-01 docs/audits app/services/finance/materialization*`.
7. Update statuses in TASK-REGISTRY.json from the WS files ("fixed here at <sha>") and regenerate ASSIGNMENTS.md
   from it. The first version was produced by a throw-away script outside the repository; edit the JSON directly
   and keep ASSIGNMENTS.md in step by hand or with a new script. Commit the five files with
   `ops/main-commit.sh commit <label> -m "..." <paths>`.

You never edit a workstream's file, never release or override a claim, never message the owner. Urgent items go to
the lead (`SendMessage` to `main`); everything else goes in this file.

**Open conflicts at handoff** (details in pass 1 below): C-12 (WS12 claims on `ops/cloud-run/**`, another campaign's
paths), C-13 (`db/schema.rb` queue: WS04 holds it, WS02 and WS07 have migrations waiting), C-14 (WS04 holds
`finance_controller.rb`; WS05 has a written need), C-15 (`store.ts` and `ledger.ts`: WS06 now, WS05 and WS03 after),
C-16 (untracked files under no claim: WS06, WS07, WS12), C-02 (`cash_flow_forecast.rb`, WS11 for 26 minutes, WS07
needs it), C-05 (`SCHEDULED_JOBS.md`, WS09 for 25 minutes), C-01 (device half of PWA-191: WS03 has not answered),
C-07/X-1 (three workstreams now edit Task 01's `lib/billie_finance_signal.rb`).

**What to watch next:**

- WS07 has not committed its record since 12:05 and holds `ledger.rb`, `receipt_reconciler.rb`, `transaction.rb`,
  `import_plan.rb`, `duplicate_detector.rb` and `settlements/`: the largest set of shared files in one hand.
- WS02's contract changed the picture: tracked writes need no call (see pass 1). Verify that WS07 removes its
  placeholder hook and that WS05's own row insert (`TransferContract::Upload#insert!`) goes through
  `Finance::BulkInsert` or Active Record, not raw SQL; raw SQL needs `Finance::Accounting::Outbox.mark`.
- Every new table must reach WS10's manifests: Rails `config/data_lifecycle.yml` and the client `dataManifest.ts`.
  New so far: `finance_budget_period_restatements` (WS06), the journal outbox tables (WS02, not committed), identity
  tables from `0008`/`0009`, columns on `users`, `billie_command_requests`, `finance_receivable_payments`,
  `finance_settlement_allocations`, `finance_budget_periods`.
- WS08, WS09, WS11, WS01, WS04, WS10 had not written their record files at 12:28 although they have committed or
  uncommitted product changes. Decisions for them in the index are inferred from claims and commit subjects.
- Agents write "last update" times ahead of the wall clock (WS05 says 13:40 at 12:28). Use `date`.
- Part B is a prepared procedure for the owner. Nobody runs it without an explicit owner instruction.

## Part A. Other campaigns and sessions found in the repository records

The claims file of this clone (`.git/billie-coordination/claims.tsv`) is local to this clone. Every claim below was
made in the checkout on the Production Mac (`/Users/helloworld/Documents/Develop/BillieWeather`) and **cannot be seen
or enforced here**: `ops/main-commit.sh claim` succeeds in this clone on a path that is claimed there. Treat the
"paths" column as claimed.

| Campaign | Lead label | Paths it owns or had claimed on the other Mac | Active? (as recorded) | Merge risk if this campaign edits those paths |
| --- | --- | --- | --- | --- |
| Local-first Production migration | `claude-582ff47d` (earlier `claude-002f0a8f`, `claude-2070f229`) | `ops/local-production/**`, `ops/cloudflare/**`, `ops/cloud-run/**`, release/composer tooling (`ops/release*.sh`), `docs/campaigns/local-first-production/**`; app changes it shipped as overlays: `lib/billie_job_guard.rb`, `lib/billie_write_fence.rb`, `lib/billie_standby.rb` (APP_CHANGES.md); runtime: `/Library/BillieWeather/**`, ports 5433 / 3100 / 8200 | **Active.** Cutover done 2026-12-10 00:48 UTC; stability window C11 until about 2026-12-11 01:00 UTC; C12 (standby deploy), failover drill and further tooling commits follow. STATE.md says it commits "every few minutes" during work | **High** for `ops/local-production/**`, `ops/cloudflare/**`, `ops/cloud-run/**`: it will keep committing there on the other Mac, so any edit here diverges. The nightly run already edited `ops/cloudflare/worker.mjs` (`88bb96b5`), `ops/cloud-run/build-release.sh` (`822acb66`), `ops/cloud-run/deploy_prod.py` (`1ad9ad45`) and `ops/release.sh` in this clone: these are the most likely textual merge conflicts at reconciliation (part B). **Medium** for `lib/billie_job_guard.rb` / `billie_standby.rb` / `billie_write_fence.rb`, claimed here by WS08: the lead there may patch the same files before C12; the nightly `63e770e6` already changed `billie_standby.rb`. WS08 must keep changes small and list each one in `patches/ws08/` so they can be re-applied by hand |
| Task 01: financial data consistency and materialization engine | `claude-eeacfe1b` (+ `-coord`, `-cons`, `-cur`, `-stmt`; preparation `claude-1aaecdfc`) | 37 claims recorded 2026-12-08: `db/schema.rb`, `db/migrate/20261208160000_*`, `20261208170000_*`, `app/services/finance/materialization*`, `account_facts.rb`, `data_deletion.rb`, `flows.rb`, `snapshot.rb`, `spending_breakdown.rb`, `insight_chat.rb`, `fx/ledger_values.rb`, `lib/billie_finance_signal.rb`, `lib/tasks/finance_materialization.rake`, `config/initializers/finance_materialization.rb`, `test/services/finance/materialization/**`, `test/services/finance/flows_test.rb`, `test/lib/billie_finance_signal_test.rb`, `test/performance/{materialization_benchmark,query_budget_test}.rb`, `test/consistency/engine_*`, `docs/campaigns/task-01/**`, `docs/handoff/CROSS_CAMPAIGN_COORDINATION.md` | **Stale but owned.** No live session since 2026-12-08 16:41. Its own RESUME-CHECKPOINT.md says all claims were released; the audit (OD-A8, 2026-12-09) found 37 still held. The two records disagree: only the owner can resolve it (resume Task 01 or `admin-release`). Engine default `off`; migrations on `main` but held out of the Production release | **High for `db/schema.rb`**: five workstreams here add migrations (DEPENDENCY-GRAPH §3). If Task 01 resumes on the other Mac and adds a migration, both sides rewrite `schema.rb` and its `version:` line. Resolution at merge: take both migration files, regenerate `schema.rb` from a scratch database, never hand-pick hunks. **High for `lib/billie_finance_signal.rb`**: see X-1 below. **Medium** for `data_deletion.rb` (WS10), `account_facts.rb` / `flows.rb` / `fx/ledger_values.rb` (WS07, WS11): do not edit; report needs |
| Project-wide audit | Director `claude-3413dc26` | `docs/audits/project-wide-audit/**` | Complete, pending owner decisions (OD-A2 … OD-A9) | Low. This campaign reads it and never edits it. Its register is the seed of TASK-REGISTRY.json |
| Nightly review (Opus) | `claude-c40b468b` | none held; 27 commits `6cccec71..468f69e1` in this clone; `NIGHTLY_REVIEW.md` untracked | Finished | None, but its commits exist **only in this clone** (part B) |
| FIE V2 (BAIE V2, forecasting, AI evaluation) | `claude-b7d5a10d` (+ `-ext`) | Branches and worktrees on the other Mac only: `fie-v2`, `fie-v2-baie`, `fie-v2-eval`, `fie-v2-forecast` (18 to 108 commits, base `2ca0ff16`, never merged). New paths: `app/services/finance/calc*`, `forecasting/**`, `app/services/ai/{evidence,numeric_guard,verification}.rb`, `app/services/baie/eval/**`; it also modifies `app/services/ai/agent.rb`, `gateway.rb`, `grounding.rb`, `insight_generator.rb`, `ask_billie_global.rb`, `billie_command/system_two/interpreter.rb`, and reuses `cash_flow_forecast.rb` logic | Dormant since 2026-12-08 05:21, never closed. Owner decisions O1-O6 / P1-P5 open | **Medium-high for WS09** (`app/services/ai/**`, `billie_command/**`: the whole directory is claimed by WS09 here) and **medium for WS11/WS07** (`cash_flow_forecast.rb`). Those branches are 270+ commits behind; every edit here to `agent.rb`, `grounding.rb`, `gateway.rb`, `interpreter.rb` is a future conflict for whoever merges FIE V2. WS09 should record in WS09.md which of those four files it changed and why. Not visible from this clone: the branches do not exist here |
| NLP & Classification V2 (phases I-III) | `claude-f4e13327`, `claude-fccdda19` (+ `-coord`, `-l4`), `claude-852f5f73` | `packages/finance-core/{src,test,schema,fixtures}/nlp`, `app/services/finance/nlp/**`, `tools/nlp-bench/**`, `docs/architecture/nlp-v2/**`, `docs/progress/NLP_V2_*`; touches `merchant_rule.rb`, `categorizer.rb` | Closed on `main` (Phase III session closed 2026-12-08 23:28) | Low. `categorizer.rb` is edited by WS02 (invalidation call): additive. Held-out set `tools/nlp-bench/corpus/heldout.jsonl` must never be read |
| OCR H1-H10 and product integration | `claude-fc3986bc` (Stage F), `claude-852f5f73` | `packages/finance-core/src/{docintel,receipt}/**`, `clients/universal/src/services/ocr/**`, `tools/ocr-bench/**`, `docs/progress/OCR_*`; named scope `app/services/finance/receipt_*.rb`, `pdf_statement_extractor.rb` | Closed, merged (`cbb8d101`) | Low. WS02/WS07 edit `receipt_reconciler.rb`, WS07 `receipt_matcher.rb`. Blind and held-out corpora must never be read |
| Performance | `claude-ef484535`, `claude-2a86b28e-pool` | planned touch points `accounts_controller.rb`, `account_table_data.rb`, `overview_data.rb`, `balance_sync.rb`, `fx/portfolio.rb`, `amounts/native_balances.rb`, `bank_account.rb`, `test/performance/**`, `docs/operations/PERFORMANCE_*` | Closed (`0989b3fb`), blocked on Production measurements | Low. WS07 claims `fx/portfolio.rb`, `native_balances.rb`, `account_table_data.rb`; WS11 adds to `test/performance/` |
| Sidebar appearance | `claude-2a86b28e-sidebar` | `test/system/sidebar_appearance_test.rb` | Stale claim since 2026-12-08 15:58 | None unless WS12 touches that test: leave it |
| Master Commander handoff, 2026-12-01 | `release-commander` / `billieweather-90`, `claude-efa64cb0-*`, `claude-3923152c-*`, `claude-7ad3f7ff`, `claude-gsi`, Codex sessions | historical: `docs/releases/2026-11-30-RELEASE-STATUS.md`, Ask Billie files, `config/initializers/sentry.rb`, `ops/cloud-run/monitoring.py` | Ended 2026-12-01; superseded by the migration campaign | None known. Codex sessions are not visible to Claude sessions: an uncommitted foreign file in the tree belongs to someone else |
| Idle interactive sessions | `claude-74f9e6e7` (`billieweather-bf`), `claude-5e2f4a78` (`billieweather-0c`) | no claims | Idle since 2026-12-09 03:27, other Mac | Unknown uncommitted work may exist there |
| Other `docs/progress/*` campaigns (Budget Engine, Fixed Assets, Accounts redesign, Reports 2, Multi-Account, Tax, Voice, AI Insight 2, BAIE, Credits) | recorded in each tracker | their feature areas | Closed trackers; no claims recorded as live | Low. WS06 edits the Budget Engine spec (`docs/architecture/budget-engine.md`): spec §7 "closed history is immutable" is changed only with owner decision O4 |

### Cross-campaign items that bite this campaign directly

- **X-1. `lib/billie_finance_signal.rb` (Task 01) must change when anyone adds a `finance_*` table or a
  `finance_transactions` column.** `test/lib/billie_finance_signal_test.rb` ("every finance table is classified on
  purpose", "every transaction column is either a fact input or declared display-only") fails otherwise. Affected:
  WS02 (journal dirty/pending tables if named `finance_*`), WS06 (`finance_budget_period_restatements`), WS07 (any new
  transaction column, PWA-156 if on a finance table), WS05 (if `create_statement` gains stored columns).
  Resolution: the workstream that adds the table claims `lib/billie_finance_signal.rb` for the minutes it takes, adds
  the table to `EXCLUDED` (derived or bookkeeping tables that do not change a materialized fact) or to `TOUCH`/`VIA`
  (authoritative data), commits it **with** the migration, and releases. It records the line in its WS file and here.
  This is the smallest edit that keeps the suite green; it is still an edit to a Task 01 file, so it is a merge
  point if Task 01 resumes, and a changed signal file means "reinstall the signal after deploy"
  (docs/campaigns/task-01/MIGRATION-AND-ROLLBACK.md §2) wherever the engine is installed. Whether an `EXCLUDED`-only
  change alters the trigger fingerprint was not checked. **Lead decision L-1.**
- **X-2. The Production release is pinned.** `ops/local-production/release/overlay.json`: base `9127f5ea`, five
  infrastructure overlays, `allow_schema_change: false` over `db/` and the identity migrations, `expected_tree`
  `809bbc38…`. Nothing this campaign commits reaches Production through that manifest; anything with a migration
  cannot be an overlay at all. Part B, step 7.
- **X-3. Paths this campaign must not edit, whatever this clone's claims say:** `ops/local-production/**`,
  `ops/cloudflare/**`, `ops/cloud-run/**`, `docs/campaigns/local-first-production/**`, `docs/campaigns/task-01/**`,
  `docs/audits/project-wide-audit/**`, Task 01's engine files, and every migration already on `main`.
- **X-4. OD-A2 stands:** do not run an official-account sync until PWA-023 is fixed (WS05 holds
  `app/services/official_account_sync`).

## Part B. Repository synchronization: picture and prepared reconciliation procedure

### Picture on 2026-12-10

| Repository | State |
| --- | --- |
| `origin/main` (GitHub) | `99df36c3` ("STATE: C12 standby images built…"), as of the lead's fetch at 11:55 CST |
| This clone (`Jyuns-Mac-Mini`, `/Users/jyunzhou/Documents/Developing/BillieWeather`) | `main` only, 51 commits ahead of `origin/main` at campaign start (24 audit follow-up commits up to `6cccec71`, 27 nightly commits up to `468f69e1`), 0 behind; 56+ ahead now and growing with every campaign commit. Nothing pushed. No hooks, no services |
| Production Mac (`/Users/helloworld/Documents/Develop/BillieWeather`) | Not inspectable from here. It pushed `99df36c3`. The owner said on 2026-12-10 (nightly O2) that it has no new commits; that was before C11/C12 work, and the migration lead commits STATE and tooling changes routinely. **Assume it holds unpushed commits** in `docs/campaigns/local-first-production/**` and `ops/local-production/**`, and possibly in `ops/cloudflare/**`, `ops/cloud-run/**`, `lib/billie_*.rb`. It also holds the FIE V2 branches, three OCR branch refs and five worktrees that do not exist here |

Both checkouts descend from `99df36c3`, so each side is a fast-forward of `origin/main` until the other pushes.
Whoever pushes second has to merge.

### Procedure (for the owner, or a session the owner instructs; nothing here is authorized yet)

Rules that hold throughout: never `--force` or `--force-with-lease`, never rebase commits that exist on the other
machine or on GitHub, every index/ref-changing Git command runs under
`ops/main-commit.sh lock <label> -- git …`, pushes go through `ops/git-sync.sh push main` only.

1. **Quiesce this clone.** All campaign agents finished or paused, `ops/main-commit.sh claims` empty or only
   records, `git status --short` shows only `NIGHTLY_REVIEW.md`. Do not reconcile while twelve agents are committing.
2. **Look at both sides before moving anything** (read-only):
   - Here: `git fetch origin` then `git rev-list --left-right --count origin/main...main` (`N 0` = ahead only).
   - On the Production Mac: `git status -sb`, `git fetch origin`, `git rev-list --left-right --count origin/main...main`,
     `git log --oneline origin/main..main`, `ops/main-commit.sh claims`.
3. **Decide who pushes first: the Production Mac.** Its unpushed commits are small, are the record of live
   Production, and sit on paths this campaign was told not to edit. Pushing it first keeps the Production checkout
   on a history it produced itself, and makes this clone (no services, nothing running from it) the one that
   absorbs the merge. On the Production Mac: `ops/git-sync.sh check origin/main..main` then `ops/git-sync.sh push main`
   (confirm Render Auto-Deploy is Off first, as GIT_SYNC.md requires). If it has nothing unpushed, skip this step.
4. **Merge here.** `git fetch origin`; if `origin/main` moved:
   `ops/main-commit.sh lock <label> -- git merge --no-ff origin/main` (an ordinary merge; `rebase` would rewrite
   100+ local commits and is not worth the risk). Expected conflict candidates, from part A:
   `ops/cloudflare/worker.mjs`, `ops/cloud-run/build-release.sh`, `ops/cloud-run/deploy_prod.py`, `ops/release.sh`,
   `ops/release_policy.py`, `lib/billie_standby.rb`, `lib/billie_job_guard.rb`, `db/schema.rb`,
   `lib/billie_finance_signal.rb`, `docs/operations/*.md`. Resolve each by keeping both intents; for the
   migration lead's paths prefer **their** side and re-apply this clone's change on top (the nightly Worker and
   release-tooling fixes are small and have tests).
5. **Detect divergence in migrations and schema** before committing the merge:
   - `git diff --name-status ORIG_HEAD origin/main -- db/migrate clients/universal/src-tauri/migrations services/identity-api/identity_api/migrations`
     and the same against `HEAD`: a file **modified** on either side (status `M`) is a stop (migrations are
     immutable); two **added** files with the same SQLite number or identity number are a stop (renumber the one
     that has never been installed anywhere: this clone's, since nothing here was built into an app).
   - `ls db/migrate | cut -c1-14 | sort | uniq -d` must print nothing.
   - Regenerate `db/schema.rb`: in a scratch database, `bin/rails db:drop db:create db:migrate` on the merged
     tree, then `git diff -- db/schema.rb` must be empty. If not, commit the regenerated file.
   - `ops/migration_safety.rb` on every migration added on either side: all must classify as additive.
   - `bin/rails test test/lib/billie_finance_signal_test.rb` (table classification) and
     `npx vitest run test/dataTablesCoverage.test.ts` (SQLite table coverage).
6. **Verify the merged tree** from a `git archive` export: full Rails suite, identity-api suite, vitest, `cargo test`,
   `ops/test_*.py`, `node --test` in `ops/cloudflare`. Then `ops/git-sync.sh check origin/main..main` and, with the
   owner's authorization for this push, `ops/git-sync.sh push main` from this clone. It is a fast-forward of
   `origin/main` by construction. If the push is refused as non-fast-forward, the other Mac pushed again: go back
   to step 4, never force.
7. **Production Mac pulls: `ops/git-sync.sh pull` (fast-forward only).** Risk to state plainly: a pull moves the
   checkout that the live Production tooling runs from. Before pulling there, check:
   - It is outside the C11 window and outside C12 / drill work (ask the migration lead; STATE.md).
   - `ops/release.sh` refuses to run with a dirty `ops/` or `bin/` (`641fca8e`); the pull must leave the tree clean.
   - The pull changes `ops/local-production/**` only by the lead's own commits (step 3 made sure of that). If this
     campaign's history carries any change under `ops/local-production/**`, `ops/cloudflare/**` or `ops/cloud-run/**`
     beyond the nightly commits, list them for the lead first.
   - **A pull releases nothing.** The running release is the tree `809bbc38…` composed from `overlay.json`
     (base `9127f5ea` + overlays + tooling pinned at `c93d74f4`). Pulled commits change Production only when
     someone edits `overlay.json` (infrastructure overlays without schema change only: `allow_schema_change` is
     false and `expected_tree` must be recomputed) or runs a normal release.
   - If hooks are enabled on that Mac (`core.hooksPath .githooks`), moving `main` starts `ops/dev-update.sh`:
     a Development build of 100+ commits with new additive migrations applied to Neon `development`, on the
     16 GB host that now serves Production (audit PWA-175). Schedule it, or pause the dev-update agent first.
8. **Before a Production release takes these commits** (a separate owner instruction; `ops/release.sh` on the
   Production Mac):
   - Decide the vehicle. Overlay: only for commits with no file under `schema_paths` and no feature flag change;
     candidates already recorded as OD-A9 (`081aab7d`, `82243f10`). Normal release: everything else. A normal
     release ends the "base `9127f5ea` + overlays" model and therefore also ships the Task 01 migrations
     (`20261208160000`, `20261208170000`, eight empty tables, engine `off`) and every migration of this campaign:
     that lifts the Task 01 release hold and is an owner decision in itself.
   - Schema on both runtimes: the Mac primary (PostgreSQL 18, :5433) and the Neon standby replicate logically
     (publication `billie_standby`, slot `billie_neon_standby`). A new table or column must exist on **both**
     before writes use it, in the order the migration lead's `schema_compat.py` / standby tooling requires
     (subscriber first for added columns). New tables need adding to the publication and the standby grants
     (`runtime-grants.sql`); the standby images must be rebuilt (C12) from the same release id.
   - Identity schema: migrations `0008`/`0009` apply at identity-api start; the release manifest lists them under
     `schema_paths`.
   - Data steps that are not schema: `users.password_chosen_at` backfill (WS04), budget scope rewrites (WS06),
     journal re-post / drain of existing Business books (WS02), revocation of platform OAuth rows (O1). Each needs
     its own prepared, owner-authorized procedure with a backup taken first.
   - Configuration that must exist before the code runs: Google Cloud OAuth client changes (WS01, O3), new
     environment variables, job schedules (DEPENDENCY-GRAPH K10), `BILLIE_PLATFORM_OAUTH` left unset.
   - Client compatibility: an older installed Stable app must keep working against the new server (transfer
     contract K5, registration proof K4, Google flow K3), and a new Stable build carries SQLite migrations 0038+
     that cannot be withdrawn once installed.
   - Gates: full regression of the exact release commit (`NEEDS_REGRESSION` now includes `migrate`),
     `rollback_check.py` verdict recorded, rollback target written before the first change.

## Part C. Live conflicts between this campaign's agents

Sources polled each pass: `ops/main-commit.sh claims`, `git status --short`, `git log --oneline 468f69e1..HEAD`,
the WS files' "Needs from other workstreams" and "Architecture decisions" sections.

### Pass 0: 2026-12-10 12:10 CST (HEAD `40f795cb`)

Records present: WS03.md (uncommitted), WS07.md (`edb8014c`), WS12.md (`0231d67c`). WS01, 02, 04, 05, 06, 08, 09,
10, 11 have claimed their record but not written it. No "Needs" entries yet. WS10 holds no claim at all yet.

| Id | Kind | Who | What | Resolution | State |
| --- | --- | --- | --- | --- | --- |
| C-01 | assignment overlap | WS07, WS03 | PWA-191 (device sync poison pill) is named for WS07 in the brief, but the repair is in `clients/universal/src/services/{ledger.ts,store.ts}`, which WS03 changes. WS07.md proposes: WS07 does the Rails side, and the device side only in files unclaimed at the time | Accept WS07's proposal with one addition: WS03 is the owner of the device half of PWA-191 (and of PWA-199 / PWA-030 on the device). WS07 writes the exact expected behaviour under "Needs" and does not edit `store.ts` | open: WS03 has not answered in its file |
| C-02 | same file | WS11 (claim 12:04), WS07 | `app/services/finance/cash_flow_forecast.rb`: WS11 holds it for the Prophet double fit; WS07 needs it for PWA-046 and PWA-047 (recurring occurrences and receivable income counted twice) | WS11 commits its Prophet change and releases the file; WS07 then takes it. If WS11 expects to hold it more than about 30 minutes, WS07 hands WS11 a failing test and the patch through WS07.md instead. The two changes touch different methods (`occurrence_dates`/baseline vs the projector call) | open |
| C-03 | assignment vs claim | WS05, WS07 | PWA-023 (admin account sync drops lifecycle): the registry first assigned it to WS07; WS05 claimed `app/services/official_account_sync` and two test files at 12:05 | Reassigned to WS05 in TASK-REGISTRY.json and ASSIGNMENTS.md | resolved |
| C-04 | identity migration number | WS01, WS04 | WS01 claimed `services/identity-api/identity_api/migrations/0008_google_flow_binding.sql`. WS04 (registration proof, possibly `password_chosen_at` on the identity side) will need a migration too; the brief gives no numbering rule for this directory | WS01 = `0008`, WS04 = `0009` and upward. Check `ls` before committing: two `0008_*` files would both apply silently | open (WS04 has no migration yet) |
| C-05 | shared record | WS09 (claim 12:05), WS02, WS06, WS08, WS10 | `docs/operations/SCHEDULED_JOBS.md` is held by WS09; at least WS02 (drain/reconcile job), WS06 (`BudgetMaintenanceJob`) and WS08 need rows in it | WS09 commits its rows and releases the file; the others append one row each with short claims. Production schedules themselves are patches for the migration lead (DEPENDENCY-GRAPH K10) | open |
| C-06 | directory-wide claims | WS09 | WS09 claimed whole directories: `app/services/ai`, `app/services/billie_command`, `app/services/billie_credits`, `app/jobs/billie_command`, `app/jobs/billie_credits`, `app/models/billie_credits`. WS02 needs a call in Billie Command handlers that write with `update_all` (K1); WS08's streamed-interpret fence touches the interpret path | Not a collision yet. WS02 and WS08 hand WS09 the call sites through their WS files, and WS09 applies them | watch |
| C-07 | Task 01 file | WS02, WS06 (and any other table adder) | New `finance_*` tables fail `billie_finance_signal_test.rb` until `lib/billie_finance_signal.rb` (Task 01's file) classifies them: part A, X-1. WS02 has claimed three new models (`journal_dirty_source`, `journal_state`, `pending_accounting_post`), WS06 one (`budget_period_restatement`) | X-1 procedure. First come, first served on the short claim | open: **lead decision L-1** |
| C-08 | uncommitted work | WS09, WS01, WS04, WS06, WS07, WS11 | `git status` shows one modified file (`app/services/billie_credits/accounting.rb`) and six new test files. Every one sits under a claim of the workstream that owns it | None needed | fine |
| C-09 | schema hotspot | WS02, WS04, WS06, WS07, WS11 | Nobody holds `db/schema.rb` or the SQLite migrations directory yet; five workstreams will | Order and rules in DEPENDENCY-GRAPH §3 | watch |
| C-10 | brief wording | WS01, WS04 | The brief names identity-api `app.py`; the file is `services/identity-api/identity_api/main.py` | Read "app.py" as `main.py` | note |
| C-11 | clock | all | WS files carry "last update" times later than the wall clock (WS03 12:40, WS07 12:30 at 12:08 real time) | Agents should take the time from `date`; this register uses `date` and claim timestamps | note |

### Pass 1: 2026-12-10 12:28 CST (HEAD `350aa69a`, 26 commits since `468f69e1`, 300+ claims)

Changes since pass 0: C-03 resolved. C-04 resolved (WS04 uses `0009_registration_client_proof.sql`; no duplicate
numbers). C-08's nine mis-scoped WS04 claims (doubled `services/identity-api/` prefix) were released and re-made
correctly at 12:15, and WS12 fixed the cause in `ops/main-commit.sh` (`36dc80ac`: claim and release normalise paths
like commit). C-10 and C-11 stand as notes. No duplicate Rails timestamps, SQLite numbers or identity numbers. No
nested claims by different labels. No commit touched another campaign's paths since pass 0.

| Id | Kind | Who | What | Resolution | State |
| --- | --- | --- | --- | --- | --- |
| C-01 | assignment overlap | WS07, WS03 | Device half of PWA-191 / PWA-199 / PWA-030 | As pass 0: WS03 owns the device half. WS03.md is still uncommitted and silent on it | open, lead decision L-2 |
| C-02 | same file | WS11 (since 12:04), WS07 | `cash_flow_forecast.rb` held 26 minutes; WS07 needs it for PWA-046/047 but has not listed the need | WS11 commits and releases after its Prophet change; WS07 writes the need in WS07.md | open |
| C-05 | shared record | WS09 (since 12:05) | `docs/operations/SCHEDULED_JOBS.md` held 25 minutes; WS02 (drain job), WS06 (`BudgetMaintenanceJob`), WS08 will need a row | WS09 releases after its commit | open |
| C-07 | Task 01 file | WS06 (done, `6eef3936`), WS02 (claimed 12:20, uncommitted) | `lib/billie_finance_signal.rb`: WS06 added one `EXCLUDED` line; WS02 is adding two. WS02.md states the addition does not change the signal fingerprint | Accepted practice unless the lead rules otherwise (L-1). Each addition is listed here for the merge with the other Mac: `finance_budget_period_restatements` (WS06); WS02's two outbox tables (pending) | open, lead decision L-1 |
| C-12 | other campaign's paths | WS12 | WS12 claimed `ops/cloud-run/deploy_prod.py`, `release_verify.py`, `build-release.sh`, `source.sh` at 12:12. `ops/cloud-run/**` belongs to the migration lead on the other Mac (part A, X-3; AGENT-BRIEF ownership map gives WS12 `ops/*.sh`, `ops/*.py`, not the sub-directory). Nothing under it has been modified yet | WS12 puts changes to `ops/cloud-run/**` in `patches/ws12/` as ready-to-apply patches, the way WS08 does for `ops/local-production/**`, and releases those four claims. `ops/release.sh`, `release_db.py`, `release_policy.py` are release tooling the migration lead also edits: keep commits small and list them in WS12.md for the merge | open, **lead decision L-3** |
| C-13 | schema queue | WS04 (holds `db/schema.rb` since 12:16, 12 minutes; `schema.rb` modified), WS02, WS07 | Untracked migrations waiting: `20261210020000_create_finance_journal_outbox.rb` (WS02, claimed), `20261210040000_add_password_provenance_and_reauthentication.rb` (WS04, claimed), `20261210070000_add_lifecycle_memory_to_settlement_allocations.rb` (WS07, **not claimed**). Committed: `060000` (WS06), `070100` (WS07), `090000` (WS09); `schema.rb` version `2026_12_10_090000` | WS04 commits migration plus `schema.rb` and releases; then WS02, then WS07. Each regenerates `schema.rb` on top of HEAD and keeps the version line at the highest timestamp present (`090000`), since all three waiting files sort below it. A scratch database that already ran a later timestamp still applies the lower ones (Rails runs any missing version) | open |
| C-14 | same file | WS04 (since 12:10, 18 minutes), WS05, WS03 | `app/controllers/client_api/v1/finance_controller.rb`: WS05.md lists the need (`create_statement`, `show`, `transactions`, `lifecycle_payload`). WS04's reason for holding it is not recorded (probably the deleted-account or reauthentication guard) | WS04 commits its edit and releases; WS05 next (its logic is in `transfer_contract.rb`, so the controller edit is small); WS03 after | open |
| C-15 | same file | WS06 (since 12:25), WS05, WS03, WS10 | `clients/universal/src/services/store.ts` and `ledger.ts`: WS10 released them, WS06 took both for a "five-line wiring change". WS05 needs `store.ts` (`exportData`); WS03 `ledger.ts` | WS06 commits the wiring and releases at once | watch |
| C-16 | uncommitted, no claim | WS06, WS07, WS12 | Untracked under no claim: `packages/finance-core/fixtures/budget-category-rewrite.json`, `budget-restatements.json`, `packages/finance-core/test/budgetCategoryRewrite.test.ts`, `budgetRestatement.test.ts`, `test/services/finance/budget_restatements_test.rb` (WS06 by name); `db/migrate/20261210070000_add_lifecycle_memory_to_settlement_allocations.rb`, `test/services/finance/lifecycle_choke_point_test.rb`, `lifecycle_transitions_test.rb` (WS07 by name); `clients/universal/test/ocr/zzProbeFd12.real.test.ts` (WS12 probe by tag; an earlier `zzProbeFd12.test.tsx` is gone) | Owners claim them. New files cannot collide, so the risk is only that another agent's commit wrapper or a full-suite run by the verification lead picks up a half-written test. The probe file should be deleted by WS12 when its measurement ends | open |
| C-17 | contract change | WS02 → WS07, WS06, WS05, WS09, WS10 | WS02 published its API (`43c23437`): writes through Active Record on journal source models, including `update_columns`, `update_all`, `delete_all`, `insert_all`, `upsert_all` and `Finance::BulkInsert.insert!`, are tracked inside the writer's transaction without any call. Only raw SQL and database cascades need `Finance::Accounting::Outbox.mark(model, ids)` / `mark_book(user_id)`. This replaces K1 in DEPENDENCY-GRAPH.md as first written ("consumers call the API") | WS07 may delete its placeholder hook (WS07.md still describes it). Consumers check for raw SQL only: WS05's `TransferContract::Upload#insert!`, WS10's erasure paths (`delete_all` is tracked; `connection.execute` is not), the PWA-013 FK `SET NULL` cascade (WS07) is a database cascade and needs `mark`. WS11 should measure the bulk import cost with the overridden relation methods | open until WS07.md reflects it |
| C-18 | contract check | WS05, WS07 | WS05 inserts version 2 rows itself to avoid `Settlements::Reconciler#after_import` inside `ImportPlan#insert!` (WS07's file), and asks WS07 for `insert!(statement, settle: false)` | WS07 answers in WS07.md. Until then two insert paths exist for statement rows: both must go through `DuplicateDetector` and `Finance::Lifecycle` the same way | open |
| C-19 | record gap | WS01, WS04, WS08, WS09, WS10, WS11 | No record file on disk at 12:28, with product commits already on `main` from WS04 (`42806550`), WS09 (`c0ebef3c`), WS10 (`dd903ea9`). WS03.md and WS06.md exist but are uncommitted | Each commits its WS file now (brief: "update and commit it at every milestone") | open |

### Pass 2: 2026-12-10 12:35 CST (HEAD `80f71fd9`, coordinator `claude-b2962c5e-coord2`)

Lead decisions recorded this pass (they close L-1, L-2, L-3): **(L-1)** new `finance_*` tables are classified with a
one-line edit to `lib/billie_finance_signal.rb` (the merge point with the other Mac; each addition is listed here);
**(L-2)** WS03 owns the device half of PWA-191 / PWA-199 / PWA-030, WS07 the Rails half; **(L-3)** WS12 may edit
Production release tooling in `ops/cloud-run` that the previous campaign already changed; files under
`ops/local-production`, `ops/cloudflare` and standby tooling are patches only.

Changes since pass 1: 6 commits (`80f71fd9` WS11 record, `e681a454` WS04 password/reauth columns, `03be4dcc` forecast
gate, `24e2a292` WS12 release export). WS01, WS03 and WS06 records now exist on disk (uncommitted). No duplicate Rails
timestamps, SQLite numbers (`0038` highest) or identity numbers (`0009`). `db/schema.rb` `version:` is `2026_12_10_090000`
and is the highest timestamp present. No nested claims. Commit `24e2a292` touched `ops/cloud-run/{build-release.sh,
deploy_prod.py,release_verify.py,source.sh}` (WS12, now permitted by L-3). Nothing else touched another campaign's paths.

| Id | State | Note and proposed resolution |
| --- | --- | --- |
| C-01 | resolved by L-2 | WS07.md accepts it (its "Needs" lists the three device items for WS03). WS03.md does not mention them yet: WS03 adds them to its record |
| C-02 | open, 25+ min | WS11 still holds `cash_flow_forecast.rb` (since 12:04); WS07.md has no need for it (PWA-046/047 are delegated to its `fd07b` fork, `recurring_forecast_occurrences.rb` is untracked). Proposal: WS11 commits or releases at its next milestone; WS07's fork claims it afterwards. If it is not released by pass 3, escalate |
| C-05 | open, 30 min | WS09 still holds `docs/operations/SCHEDULED_JOBS.md`. Proposal: WS09 commits its rows and releases; WS02/WS06/WS08 append one row each afterwards |
| C-07 | resolved by L-1 | `lib/billie_finance_signal.rb` is modified in the tree (WS02 holds it, +2/-1 lines). Additions to merge by hand later: `finance_budget_period_restatements` (WS06, committed), WS02's two outbox tables (uncommitted) |
| C-12 | resolved by L-3 | WS12's cloud-run edits are accepted; WS12 lists each file in WS12.md for the merge with the other Mac |
| C-13 | open, WS04 holds `db/schema.rb` since 12:16 (about 19 min) | WS04's migration is now committed (`e681a454`) but its claim stands, so WS02 (`020000`) and WS07 (`070000`, still unclaimed) wait. `db/schema.rb` is modified in the tree (WS04 hunk at line 3064 or a partial one). Proposal: WS04 commits `schema.rb` if its change is finished and releases now; then WS02, then WS07 (WS07 claims the migration file first). Escalate at pass 3 if WS04 still holds it |
| C-14 | open, 25 min | WS04 holds `client_api/v1/finance_controller.rb` since 12:10 (not committed). Proposal as pass 1: WS04 commits, then WS05, then WS03 |
| C-15 | watch | WS06 holds `store.ts` since 12:25 (about 5 min). WS05 and WS03 wait |
| C-16 | partly resolved | All WS06 and WS07 untracked files are now covered by claims. Remaining under no claim: `clients/universal/test/ocr/zzProbeFd12.real.test.ts` (WS12 probe by tag). WS12 deletes it when its measurement ends and never commits it |
| C-17 | resolved | WS07.md states `Finance::Lifecycle` has no journal hook and WS07 adds no raw SQL writes. Still open for WS05 (`TransferContract::Upload#insert!`, `reconcile!` uses `update_columns`, which is tracked, but WS07 asks for `Lifecycle.suggestion!`) and for WS10's erasure paths |
| C-18 | open | WS07.md has no answer yet about `ImportPlan#insert!(statement, settle: false)` that WS05 needs. WS07 answers in its file |
| C-19 | partly resolved | Records on disk: WS01, WS02, WS03, WS05, WS06, WS07, WS10, WS11, WS12. Committed: WS02, WS05, WS07 (stale since `edb8014c`; "last update 14:10" is ahead of the clock), WS10, WS11, WS12 (stale since `0231d67c`, but it has since committed seven product commits). Uncommitted: WS01, WS03, WS06. **Missing: WS04** (commits `42806550`, `e681a454`, `e6dd964e`), **WS08** (uncommitted lib changes, patches dir), **WS09** (`c0ebef3c`, `20261210090000`, large claims) |
| C-20 | new, cross-workstream need | WS07 asks WS10 to clear `matched_transaction_id` / delete `finance_forecast_snapshots` and `finance_forecast_assumptions` in `Finance::DataDeletion#delete_records!` (PWA-013). WS10 owns the file; WS10.md has no answer yet. Also WS07 asks WS05 to replace the `update_columns` in `transfer_contract.rb#reconcile!` |
| C-21 | new, cross-workstream need | WS01 needs WS04's files `registration.ts`, `Register.tsx` and `privacy.test.ts` (Google flow calls: `startGoogle`, `redeemGoogle`, `openGoogle`). WS04 has committed to `Register.tsx` territory (`42806550`) and has no record file, so nobody has accepted the need. Proposal: WS04 reads WS01.md "Needs" and either applies the listed change or releases those three files to WS01; both sides review each other's contract (brief) |
| C-22 | new, contract | WS11 (forecast service honours `X-Billie-Deadline-Ms`) asks WS09 to pass its remaining request budget; WS09 has `app/services/ai/deadline.rb` untracked. Proposal: WS09 records whether it adopts the header |
| C-23 | note | Claims count: ws04 holds 80, ws07 63. Large claim sets lengthen conflicts; request that each releases files it no longer edits |

### Decisions made by the lead (recorded pass 2)

- L-1, L-2, L-3 as above. Their text under "Decisions wanted" below is kept for history and is closed.

### Pass 3: 2026-12-10 12:41 CST (HEAD `6118abb6`, early stop: escalated to the lead)

Since pass 2: six commits (WS12 tooling PWA-176/177, WS07 `01fb7026` and `bbb441dc`, WS03 `6d2c30c5`). `db/schema.rb` is
released and clean (version `090000`); WS02 (`020000`) and WS07 (`070000`) migrations are untracked and neither holds
`db/schema.rb` yet: C-13 is down to "take your turn". SQLite `0039_settlement_reversal_memory.sql` (WS03-a, untracked,
under the directory claim) follows `0038`. No duplicate timestamps or numbers. WS04.md and WS09.md now exist (C-19 left:
WS08). C-02 resolved (WS07 now holds `cash_flow_forecast.rb`; WS11 released it). `store.ts` moved from WS06 to WS03-a (C-15).

Still open and escalated: **C-14** (WS04 holds `finance_controller.rb` 30 min, WS05 and WS03 wait), **C-05** (WS09 holds
`SCHEDULED_JOBS.md` 35 min, WS02/WS06/WS08 need rows), **C-18** (WS07 has not answered WS05), **C-20/C-21** (WS10 and
WS04 have not accepted the needs from WS07 and WS01), **C-16** (`zzBeforeFd12.real.test.ts`, WS12 probe, under no claim).
Proposed resolutions are in pass 2.

### Decisions wanted from the lead (all passes; L-1 to L-3 closed in pass 2)

- **L-1 (X-1 / C-07):** ratify or replace the practice of one-line `EXCLUDED` additions to Task 01's
  `lib/billie_finance_signal.rb`.
- **L-2 (C-01):** WS03 owns the device half of PWA-191 / PWA-199 / PWA-030.
- **L-3 (C-12):** WS12 and `ops/cloud-run/**`: patches only, or direct edits accepted as a known merge point.

## Reconciliation status 2026-12-10 (pre-Fable Workstream A, `claude-b2962c5e-coord3`, 13:05 CST)

Verified, read-only:

- `git fetch origin` succeeded. `git rev-list --left-right --count origin/main...HEAD` gives `0 96`: 0 behind, 96 ahead, HEAD `7ca7b6fd`. `origin/main` is still `99df36c3`-based; nothing in this clone has been pushed.
- The previous campaign's range `6cccec71..468f69e1` (27 commits; 28 with `6cccec71` itself): every one is an ancestor of HEAD (`git merge-base --is-ancestor`, checked per commit). The 24 audit follow-ups up to `6cccec71`, the 27 nightly commits and the campaign commits since `468f69e1` (46) make up the 96 (some overlap in counting with the 51 at campaign start).
- `~/Documents/Develop/BillieWeather` does not exist on this machine. The Production Mac mini (`/Users/helloworld/Documents/Develop/BillieWeather`) is another host; its checkout, branches, worktrees and unpushed commits cannot be inspected from here. Whether it holds unpushed commits is unknown.

What must be compared or transferred when the owner reconciles (nothing here is authorized; do not push):

1. Commit ranges: `99df36c3..HEAD` here (96 commits, of which `468f69e1..HEAD` are 46 campaign commits) against whatever the Production Mac has on `main` beyond `99df36c3`. Whoever pushes second merges. Expected overlap areas: `docs/campaigns/local-first-production/**`, `ops/local-production/**`, `ops/cloudflare/**`, `ops/cloud-run/**`, `lib/billie_*.rb`.
2. Rails migrations, `db/migrate` (committed today: `20261210040000` password provenance and reauthentication, `20261210060000` budget restatements, `20261210070100` receivable payment client request id, `20261210090000` Billie Command origin; untracked, uncommitted: `20261210020000` finance journal outbox (WS02), `20261210070000` settlement lifecycle memory (WS07)). Task 01 (`claude-eeacfe1b`) may have added migrations on the other Mac after `20261208170000_create_finance_flow_valued_facts`: compare `ls db/migrate` and `db/schema.rb` version on both sides; two `20261210...` timestamps there would need a rename of the unpushed one before anything is applied.
3. Identity-api migrations `services/identity-api/identity_api/migrations`: last committed `0007`; `0008_google_flow_binding.sql` (WS01) and `0009_registration_client_proof.sql` (WS04) are untracked. Compare numbers with the Production Mac (it deployed identity-api from the same tree; a different `0008` or `0009` there is a collision).
4. Universal Client SQLite `clients/universal/src-tauri/migrations`: `0038_tag_name_length.sql` committed today; `0039_settlement_reversal_memory.sql` untracked (WS03-a). Installed apps verify checksums: a differing file with the same number on the Production Mac side must never be edited, the later one is renumbered.
5. Task 01 files edited today: `lib/billie_finance_signal.rb` (modified, +2/-1, the `EXCLUDED` addition; decision L-1), `app/models/finance/*`, `app/services/finance/fx/portfolio.rb`, `app/services/finance/materialization*`; Task 01 owns them, so every edit must be merged with its latest version from the Production Mac.
6. `ops/cloud-run/**` edits (WS12, L-3) and `ops/release_db.py` (modified, uncommitted): compare against the Production Mac's `ops/` which the migration lead edits routinely; the Cloud Run, Cloudflare and release tooling there is live.
7. Uncommitted WIP: about 304 modified or untracked paths under Fable claims; the snapshot is `~/.billieweather-dev/campaigns/claude-b2962c5e/wip-20261210T1302/`. Only committed work travels with a push.

### Pass 4 (coordination pass 2): 2026-12-10 13:58 CST (HEAD `824f9c7d`)

- Hotspots held more than 20 minutes: `finance_controller.rb` by ws04 (since 12:10, 108 min; C-14 still open, WS03 and WS05 still need it), `store.ts` by ws03-a (since 12:38, 80 min; ws03-a now holds 3 paths, so this is probably stale). Released since pass 1: `db/schema.rb` (unclaimed), `src-tauri/migrations`, `base_controller.rb`, identity `main.py` (not in the claims list any more).
- Migrations: no duplicate number anywhere. Rails `110000` was committed (824f9c7d) while `20261210020000` (WS02 journal outbox) and `20261210070000` (WS07) are still untracked: they are older timestamps, so a later commit sorts before `110000` and `schema.rb` version stays `110000`; harmless, but each needs `db/schema.rb` updated by its committer. SQLite `0039` and identity `0008`, `0009` still untracked.
- Unclaimed untracked files: `packages/finance-core/test/budgetMinorUnits.test.ts` (probably WS06; its sub-lead should claim or commit) and `NIGHTLY_REVIEW.md` (intentional, never staged).
- Doubled prefixes: none.
- Conflicts between agents: none new. The LOW agent skipped PWA-148 (WS04 holds the locale files): WS04 sub-lead to take it. VL2-1: `03f9ba9e` regresses over-long date parameters into a 500.

### C-18 本地解决

`1faafb03` 已将 WS05 的自建行写入替换为 WS07 提供的 `ImportPlan#insert!(statement, settle: false)`，保留重复检测且不自动修改目标账本现存收据或待结算交易。变更前的失败样例和 21 项修后测试记录于 WS07。
