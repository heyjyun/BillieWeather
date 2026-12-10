# Agent brief: Fable deep architecture, security and financial integrity campaign

Every agent of this campaign reads this file first. Lead: `claude-b2962c5e` (Fable 5.2, Principal Architect).
Started 2026-12-10 at `468f69e1`. It continues the Opus nightly review (`NIGHTLY_REVIEW.md` in the repository root,
untracked: read it, never stage or edit it).

## Ground truth about this machine

- Checkout: `/Users/jyunzhou/Documents/Developing/BillieWeather`, branch `main`, the only branch. Host
  `Jyuns-Mac-Mini`. It is a clone with **no** Development or Production services, no Dev.app, no Stable app.
  `core.hooksPath` is unset, so commits do not trigger Development builds. Do not set it.
- Production runs on a **different** Mac mini (checkout `/Users/helloworld/Documents/Develop/BillieWeather`,
  release `809bbc38`, local-first cutover done 2026-12-10 00:48 UTC, stability window C11 until about
  2026-12-11 01:00 UTC, lead `claude-582ff47d`). It is not reachable from here. That checkout may hold commits
  and file claims this clone cannot see (for example Task 01, `claude-eeacfe1b`: `db/schema.rb`,
  `app/services/finance/materialization*`, `account_facts`, `fx/ledger_values`).
- Local `main` is 51 commits ahead of `origin/main`, 0 behind. Nothing is pushed. **Do not push, deploy, or touch
  any remote service** (Neon, Cloud Run, Cloudflare, Secret Manager, Google Cloud, Render, GitHub settings).

## Pre-Fable phase (owner instruction, 2026-12-10 ~13:00 CST; supersedes rule 10 below while it lasts)

- All twelve Fable workstream agents stopped at about 12:55 CST on the Fable usage limit (resets 14:00 CST).
  Their uncommitted work stays in the tree under their `claude-b2962c5e-wsNN` claims. A full copy (HEAD,
  status, claims, tracked diff, untracked tarball) is in
  `~/.billieweather-dev/campaigns/claude-b2962c5e/wip-20261210T1302/`.
- Lead is now `claude-b2962c5e` on **Opus 5.5**. **Do not launch or resume any Fable agent** unless the owner
  explicitly authorizes it. Use Opus for complex repairs and verification, Sonnet for routine work, tests and
  coordination, Haiku for mechanical work.
- A pre-Fable agent that takes over a paused workstream's files uses that workstream's label (the claims are
  this campaign's own) and records in the WS file, under a heading `## Pre-Fable triage (<label>, <model>)`,
  what it committed, what it verified, and what it left for Fable. It never discards or rewrites WIP it cannot
  finish: it leaves it in the tree, claimed, and documents it.
- **Routing (owner amendment, ~13:05 CST): if Opus can reliably solve it, solve it now.** Severity, size,
  security, financial data, migrations or "it was a Fable workstream" are not reasons to wait. Most of today's
  Fable designs are written down in the WS files and docs/architecture: implement against them. Reserve a part
  for Fable only with one of these concrete reasons, written in the WS file: competing system-wide financial
  invariants; fundamentally uncertain security architecture; complex distributed-state consistency; a
  cross-subsystem trade-off with several plausible long-lived solutions; a root cause Opus cannot establish;
  repeated failed attempts; or a repair that would be speculative, high-risk redesign.
- High-impact changes (identity, journal, settlement, transfer, sync, credits) still need a second agent's review
  before commit (an Opus reviewer sub-agent is fine), and tests passing in a clean `git archive HEAD` export plus
  the overlay.
- **Parallelism:** each sub-lead decomposes its workstreams and runs up to 3 helper sub-agents at a time
  (Opus/Sonnet/Haiku by difficulty), each owning disjoint files under a `-x` label suffix. The machine is
  memory-bound (12 cores, 32 GB, swapping): wrap every Rails suite, full vitest run, pytest suite or cargo build
  in `/private/tmp/claude-501/s/392641121415/scratchpad/bin/test-slot <command>` (at most 4 heavy runs at once);
  reading, editing and single small test files do not need a slot.
- Pre-Fable records live next to this file: `PRE-FABLE-STATUS.md`, `PRE-FABLE-FIXES.md`,
  `PRE-FABLE-VERIFICATION.md`, `FABLE-TASK-REGISTRY.json`, `FABLE-HANDOFF.md`, `FABLE-MASTER-PROMPT.md`.

## Rules (AGENTS.md and CLAUDE.md apply in full; these are the parts that bite)

1. `main` only. No branches, no `git worktree`, no detached HEAD, no stash, no reset, no checkout of paths you did
   not change. Never revert, reformat, stage or commit a change you did not make.
2. Your session label is given in your prompt (`claude-b2962c5e-wsNN`). Before editing a path:
   `ops/main-commit.sh claim <label> <path>...`. If it is claimed by another label, do not touch it: work on
   something else and retry later, or record the need in your workstream file under "Needs from other workstreams".
3. Commit small, verified steps: `ops/main-commit.sh commit <label> -m "<message>" <path>...` with exactly your
   paths. Never `git add -A`, `git add .`, `git commit -a`. No AI co-author trailers. Message style: follow
   `git log` (plain sentence saying what changed for the person or the system; mention the finding id).
4. Release claims on shared hotspots as soon as your commit lands; release everything when you finish:
   `ops/main-commit.sh release <label>`.
5. Shared hotspots are held only for the minutes it takes to edit, test and commit:
   - `db/schema.rb` plus `db/migrate/` (claim `db/schema.rb` before adding a Rails migration). Use the timestamp
     prefix `202612100NN` + four digits, where NN is your workstream number (WS02 → `20261210020000`,
     `20261210020100`, …), so files never collide. Additive migrations only (new tables, new nullable columns,
     new indexes). Never edit a migration that is already on `main`.
   - `clients/universal/src-tauri/migrations` (claim the directory; take the next free number while you hold the
     claim; commit before releasing). Additive only; installed apps verify checksums of existing files.
   - Files named under "Ownership map" as shared.
6. Never run anything against real data or live services. Tests use disposable resources only:
   - Rails: `TEST_ENV_NUMBER=<your tag> RAILS_ENV=test bin/rails db:test:prepare` then
     `TEST_ENV_NUMBER=<your tag> bundle exec ruby -Itest <files>` (or `bin/rails test <files>`). Your tag is
     `fdNN` (verification lead: `fdv`). Never use the untagged database or tags 0-6. Keep `PARALLEL_WORKERS<=3`.
   - identity-api: `cd services/identity-api && IDENTITY_TEST_DATABASE_URL=postgresql://localhost/bw_identity_fdNN_test uv run pytest ...`
     (create that database yourself; never use `billieweather_identity_test`).
   - Universal Client: Node 24 is at `~/Library/Application Support/Gongchengsi/node/current/bin` (read-only; put
     it first on `PATH`). mise's own Node installs are empty. `cd clients/universal && npx tsc --noEmit`,
     `npx vitest run <files>`. Node 26 gives false localStorage failures: do not use it.
   - ops: `uv run --python 3.13 --with pytest pytest ops/test_*.py` (system Python is 3.9). Cloudflare:
     `node --test` in `ops/cloudflare`.
   - PostgreSQL 18 is on `/tmp:5432`. Extra clusters go in your scratch directory on a free port.
   - Scratch directory: `/private/tmp/claude-501/s/392641121415/scratchpad/<your tag>/`. Stop every process you
     start and drop every database you create when you finish.
7. Other agents edit this same tree at the same time. A test failure in a file you do not own may be another
   agent's half-finished edit: check `git status --short` and `ops/main-commit.sh claims`, re-run later, and if you
   need a clean view export one with `git archive HEAD | tar -x -C <scratch>` (overlay your own patch on top).
   Full-suite runs belong to the verification lead (`fdv`); you run the suites for what you changed plus adjacent
   suites.
8. Authorization boundaries. Not authorized, prepare only: Production operations of any kind, pushes, real
   failover or routing changes, Google Cloud OAuth client changes, credential revocation or rotation, deleting real
   data, destructive or data-rewriting migrations, enabling features that are disabled in Production, deleting CI
   workflows. Put the exact prepared procedure in your workstream file and the decision in "Owner decisions".
9. Do not ask the owner questions. For reversible engineering choices: pick the strongest practical option,
   record the alternatives and the reason in your workstream file ("Architecture decisions"), implement, verify,
   continue. For a real owner decision: implement everything that does not depend on it, prepare tested
   alternatives where feasible, and record it.
10. Models (owner amendment, 2026-12-10 ~12:35 CST: Fable-led, not Fable-only). Pick the lowest-cost model that
    can reliably do the task to standard; at most 3 sub-agents at a time:
    - **Fable** (`model: "fable"`, `effort: "medium"`): architecture, invariants, security design, competing
      system-wide constraints, high-risk root causes. The Fable workstream agent does or directly supervises these.
    - **Opus** (`model: "opus"`): complex but well-defined implementation of a contract Fable has written down,
      independent review and verification, difficult regression debugging, release engineering.
    - **Sonnet** (`model: "sonnet"`): routine implementation, well-defined fixes, regression and integration
      tests, standard refactoring, build and verification runs, technical documentation, coordination.
    - **Haiku** (`model: "haiku"`): file discovery, log and test-result collection, mechanical edits, registry
      and inventory upkeep. Never independent security or financial decisions.
    Escalate Sonnet → Opus → Fable on repeated failure, architectural uncertainty or unexpected complexity. A
    delegated agent gets its own label suffix (`...-wsNN-a`), obeys this brief, and its work is reviewed by you
    before it is committed. An implementer is never the only verifier of its own high-impact change. Record in
    your WS file under "Model allocation": each delegated task, the model requested, the model the sub-agent
    reported, what you did yourself, and every escalation with its reason. Never claim an unverified assignment.

## Evidence standard

For each defect: (1) establish the current behaviour from the code at HEAD (the nightly review and the audit
register are leads, not facts; many items were fixed since), (2) reproduce with a failing test where practical,
(3) root cause, (4) repair, (5) regression test that fails on the pre-fix code, (6) run adjacent suites,
(7) record it. Do not weaken tests, add conditional skips, or claim a runtime result you did not observe. Label
mocked providers as mocked. Distinguish: confirmed defect / already fixed / not reproducible / hypothesis.

## Records you maintain

`docs/campaigns/fable-deep-architecture/workstreams/WSNN.md` (claim it under your label). Update and commit it
at every milestone so a new session can resume without you. Sections:

- Status (one line: INVESTIGATING / IMPLEMENTING / VERIFYING / DONE / BLOCKED) and last update time
- Scope and findings reconciled (finding id → confirmed / fixed earlier at <sha> / fixed here at <sha> / deferred + why)
- Architecture decisions (decision, alternatives, reason) and contracts introduced (with file paths)
- Commits (sha, one line each)
- Tests run (command, counts, what was mocked) and before/after measurements
- Migrations added (Rails and SQLite), with backfill and rollback notes
- Needs from other workstreams / conflicts
- Owner decisions (exact decision, options, recommendation, consequence of waiting, prepared procedure)
- Remaining risks and next steps (exact enough to resume)

Long design contracts go in `docs/architecture/` (new file or the existing spec for that subsystem), not only in
the workstream file. Do not create other planning documents.

Your final message to the lead: under 400 words. State what was repaired (with shas), what was verified and how,
what is still open and why, and owner decisions. Say plainly what you did not verify.

## Ownership map (who edits what; "shared" means short claims and small commits)

| Area | Owner | Shared with |
| --- | --- | --- |
| `services/identity-api/identity_api/google.py`, Google flow tests, `app/services/client_api/google_assertion.rb`, `SessionsController#google`, Tauri/client Google sign-in code, `docs/infrastructure/GOOGLE_SIGN_IN.md` | WS01 | |
| `identity_api/registration.py`, password/reset, Rails verify-email pages, account deletion, reauthentication, `users.password_chosen_at`, Doorkeeper/platform OAuth, Login History | WS04 | |
| identity-api `app.py`, settings, DB schema/migrations, shared client auth screens | shared WS01/WS04 | WS04 reviews WS01's contracts and vice versa: read each other's WS file before touching the shared files |
| `app/models/concerns/finance/journal_source.rb`, `Finance::MultiCurrency` posting, journal invalidation mechanism, reconcile jobs | WS02 | |
| Call sites of the invalidation in `ledger.rb`, `receipt_reconciler.rb`, `category.rb`, `categorizer*`, `statement.rb`, bulk import | WS02 adds its calls | WS07 (lifecycle logic in the same files), WS06 (`category.rb` budget side) |
| Settlements, refunds, receivables, loan allocations, recurring occurrence identity, re-import of deleted rows, PWA-013/022/028/030/039/161/191/195/199 | WS07 | |
| Budgets (`budget_*`, `budget_scopes.rb`, `budget_history.rb`, client `budget/`), category rename/merge/remove effect on budgets | WS06 | |
| Client sync: `webSync*`, sync queues/outboxes, dimension sync, merge semantics, tag length, Rails sync endpoints | WS03 | |
| Transfer contract: `transfer.ts`, `cloudUpload.ts`, `store.ts` `exportData`, Rails `ClientApi::V1::FinanceController#create_statement` | WS05 | WS03 (`store.ts`), WS10 (backup/snapshot) |
| Backup, restore, snapshots, data deletion, table coverage manifests, privacy retention, account deletion data side | WS10 | |
| `lib/billie_standby.rb`, `lib/billie_job_guard.rb`, write fence, failover simulation | WS08 | `ops/local-production/**`, `ops/cloudflare/**` coordinator and `docs/campaigns/local-first-production/**` belong to the migration lead on the other Mac: **do not edit**; put ready-to-apply patches in `docs/campaigns/fable-deep-architecture/patches/ws08/` |
| `app/services/ai/**`, Billie Command, Ask Billie, credits | WS09 | |
| Performance: report export, forecast/Prophet/Chronos, receipt blobs, Accounts & Assets queries, benchmarks under `test/performance/` | WS11 | coordinate in WS files when a hot path belongs to another workstream |
| `ops/*.sh`, `ops/*.py` release, git-sync, main-commit, dev-update tooling, `.githooks`, `.github/workflows`, Rust toolchain and `cargo test`, flaky tests | WS12 | `ops/main-commit.sh` is used live by every agent: test changes to it in a scratch copy first and commit only a passing version |
| Campaign records other than WS files | Coordination agent, lead | |
