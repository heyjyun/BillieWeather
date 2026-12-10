# Conflict register: Fable deep architecture campaign

Maintained by the coordination agent (`claude-b2962c5e-coord`). Part A and part B are written from repository
records only: nothing on the Production Mac, GitHub settings or any live service was inspected, and `git fetch` was
last run by the lead at 2026-12-10 11:55 CST. Part C is refreshed on every coordination pass.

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

### Decisions wanted from the lead

- **L-1 (X-1 / C-07):** confirm that a workstream adding a `finance_*` table or `finance_transactions` column may make
  the one-line classification edit in Task 01's `lib/billie_finance_signal.rb`, or name another route (for example
  table names outside the `finance_` prefix, which only hides the question).
- **L-2 (C-01):** confirm WS03 owns the device half of PWA-191 / PWA-199 / PWA-030.
