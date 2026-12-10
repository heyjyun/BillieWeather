# FT-1: Device sync merge semantics (prompt for a fresh Claude Code session, recommended model: Fable)

Copy everything below the line into a new Claude Code conversation started in the repository. It assumes no access to
the audit campaign's history.

---

You are a senior engineer working on BillieWeather, a personal-finance app with a Rails/PostgreSQL website and a
Tauri desktop app (React + SQLite, `clients/universal`). Repository: `/Users/helloworld/Documents/Develop/BillieWeather`.
Your task: design and implement a principled merge policy for the **web → device sync**. Several confirmed defects
show the current apply step has no ownership model. Do the design first, then implement it in phases with tests.

## 1. Required reading (in this order, before any edit)

1. `AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md`: project rules (main-only, claims, tests). They override anything below if they conflict.
2. `docs/audits/project-wide-audit/FABLE-TASK-BACKLOG.md`, section FT-1 (context and acceptance criteria).
3. `docs/audits/project-wide-audit/raw/R3a.json` (findings R3a-01, -02, -03, -07, -08, -11), `raw/A03-A15.json` (A03-A15-09),
   `raw/V3-verification.json` (E1, E3, E4 verdicts).
4. Evidence probe (synthetic, executed by the verifier): `docs/audits/project-wide-audit/FABLE-PROMPTS/evidence/V3-E1-E3-E4-sync-probe.test.ts`
   and `V3-vitest.config.ts`. Their absolute paths point at a scratch folder that no longer exists, so copy them into your own scratchpad and fix the paths.
5. Code: `clients/universal/src/services/webSync.ts` (whole file: `syncFromWeb`, `fetchWebData`, `webLifecycle`/`oneOf`,
   `dimensionMergeStatements`, `applyWebDimensions`, `applyWebTransactionDimensions`);
   `clients/universal/src/services/store.ts` `applyWebData` (~lines 1555-1755) and `dedupeIndex`;
   `clients/universal/src/services/ledger.ts` `refundCandidates`, `linkRefund`, `linkTransfer` (~2058-2125) and every
   `locally_modified` / `user_locked_fields` writer (grep);
   `clients/universal/src/services/history/{policy.ts,recorded.ts,history.ts}` (undo model);
   `clients/universal/src/services/localSettlements.ts`;
   `clients/universal/src/hooks/useFinance.tsx` `runSync` (~197-230);
   `clients/universal/src-tauri/migrations/0002_web_sync.sql`, `0007_ledger.sql`, `0008_refund_integrity.sql`,
   `0009_*`, `0010_editing_history.sql`, `0017_multi_currency_ledger.sql`, `0022_recurring_match_members.sql`, and the latest
   migration number (`ls clients/universal/src-tauri/migrations`);
   `clients/universal/src-tauri/src/transaction.rs` (`execute_all`, `MAX_STATEMENTS`);
   server side, read only: `app/controllers/client_api/v1/finance_controller.rb` (`show`, `transactions`, dimensions endpoints).
6. Existing tests: `clients/universal/test/{webSync.test.ts, store.test.ts, refundIntegrity.test.ts, ledger-store.test.ts}`
   and `test/helpers` (`newStore`, sql.js driver).

## 2. Rules (non-negotiable)

- **Main only.** No branches, worktrees, detached HEAD, `git stash/reset/clean/checkout`. Never revert, reformat or stage
  changes you did not make: other sessions and the owner edit this checkout concurrently.
- **Session label**: `claude-<first 8 characters of your session id>`.
- **Claim before editing**: `ops/main-commit.sh claims`, then `ops/main-commit.sh claim <label> <path>...`. If a path is
  claimed by someone else (even a stale-looking claim), do not touch it. Never use `admin-release`.
- **Commit only through** `ops/main-commit.sh commit <label> -m "<message>" <path>...` (exact paths; never `git add -A`,
  `git add .`, `git commit -a`). Run any other index-changing git command as `ops/main-commit.sh lock <label> -- git ...`.
  Do not add AI co-author trailers. Release claims at the end: `ops/main-commit.sh release <label>`.
- **Cutover window check before every commit.** A local-first Production migration may be running. Read
  `docs/campaigns/local-first-production/STATE.md` and `state.json`, and run `python3 -I ops/agent-census.py`. If the window
  C0-C9 is open or the migration lead asked for a commit freeze, do not commit: keep working, then commit later. Each `main` commit
  triggers an automatic Development rebuild on a shared 16 GB machine, so batch commits (a few per phase, not one per file).
- **Never touch Production or shared runtime**: PostgreSQL :5433, Neon, Cloud Run, Cloudflare, Google Secret Manager,
  `/Library/BillieWeather`, anything under `ops/local-production/`, `ops/cloudflare/`, `ops/cloud-run/`, `ops/release*.sh`.
  Do not touch the Development services (:3000, :8100, :5434), the Dev or Stable app, or the owner's SQLite files. Do not run `ops/dev-update.sh run` or
  `ops/install-dev.sh`. Never build or launch an app bundle.
- **Tests** use synthetic data only: Vitest (`cd clients/universal && nice -n 15 npx vitest run <files>`), `nice -n 15 npx tsc --noEmit`,
  `cd clients/universal/src-tauri && nice -n 15 cargo test`. Run targeted suites first, and the full client suite once per phase.
  No paid API calls, no network.
- **SQLite migrations are append-only**: installed apps verify checksums. Never edit an existing migration (including 0008/0009).
  To change a trigger, add a new numbered migration that drops and recreates it, and claim
  `clients/universal/src-tauri/migrations` before you add one. Check whether migration-checksum tests or a migration list in Rust
  (`src-tauri/src`) must be updated.
- **No Rails migration.** `db/schema.rb` is claimed by another campaign (Task 01). If your design truly needs a server
  change, keep it additive and optional (new JSON fields that old clients ignore), with no schema change, or record it as a blocker.
- Do not touch `packages/finance-core/src/{nlp,docintel,receipt}` or `clients/universal/src/services/ocr` (other campaigns).

## 3. The problem, with evidence

The device keeps "web copies" (`transactions.remote_id IS NOT NULL`, `entry_origin='web_copy'`) of the website's ledger. Sync
is **one-way** (website → device). The person can still annotate copies locally (category, kind, tags, merchant/project, note,
excluded; such edits set `locally_modified=1` and sometimes `user_locked_fields`) and can attach **device-only relations** to them:
refund links (`transaction_links.link_type='refund_of'` plus `link_hint`/`link_target_id`), transfer pairs (both legs
`kind='transfer'` plus a link), tags, recurring matches, settlement links. `applyWebData` then:
- overwrites `amount_cents`, `booked_on`, statement, description (unless locked) always, and `kind`/category/excluded unless
  `locally_modified` (`store.ts` ~1653-1670);
- deletes any copy missing from the full download, together with its links and tags (`store.ts` ~1709-1716): a hard delete, no trash,
  no history entry;
- puts everything into **one** SQLite transaction (`db.transaction` → Rust `execute_all`, refused above 100,000 statements).
Then `applyWebDimensions` and `applyWebTransactionDimensions` run as **separate** transactions, and only then `markWebChecked(version)`.

Confirmed defects:
1. **Poison pill (R3a-01, verifier E1 CONFIRMED, high).** `refundCandidates` offers web copies as refund targets. `linkRefund`
   marks only the refund row as locally modified. If the website later reclassifies that expense (for example to a transfer) or lowers its amount
   below the linked refunds, trigger `transactions_refund_expense_guard` (0008) raises `refund_too_large`. The whole download rolls back,
   `markWebChecked` never runs, and **every later sync fails the same way**. The UI shows only "failed". Reproduced in the probe for both a
   kind change and an amount change.
2. **Hard delete of edited or linked copies (R3a-03, E3 CONFIRMED, medium).** A web deletion removes a copy the person linked as a
   transfer partner. The device-only leg stays `kind='transfer'` with no partner, so it drops out of income and expense. Tags vanish.
   There is no undo and no trash.
3. **Lost update (R3a-02, E4 CONFIRMED, low).** `keepLocal` is decided on a snapshot read. Several awaited reads later, the batch
   writes without a `locally_modified` predicate. `applyWebTransactionDimensions` reads `locally_modified` once, then awaits one
   SELECT per row for tags, then replaces tags. A tag edit made during the sync is reverted even when the website did not change the row.
4. **Dimension adoption by name (R3a-08 + A03-A15-09, by reading).** A device-created merchant/project/tag whose name matches a
   website row case-insensitively gets the website's `remote_id`. If the website row later disappears, the code clears `project_id`/`merchant_id` on
   **all** transactions (device-only ones too), deletes all tag assignments of that tag, and runs `DELETE FROM budgets WHERE project_id = ...`.
   `byName` is not consumed after a match, so two website rows that differ only in case flip one local row each sync.
5. **Statement cap (R3a-07, medium confidence).** 3 statements per removed copy plus 1 per update. Removing about 33k copies exceeds
   `MAX_STATEMENTS`, so the device never converges.
6. **Enum coercion (R3a-11, info).** Unknown lifecycle values become `posted`/`not_required` instead of being refused.

## 4. Deliverables

**Phase 0: design document** (commit it before code): `docs/architecture/device-sync-merge-policy.md`. It must contain:
- A table of every column and relation of a web copy: owner (website, device overlay, device-only relation) and the rule
  applied on download (overwrite, keep local, merge, repair).
- The invariants the apply step must preserve (refund sum ≤ expense; no `link_hint`/`link_target_id` without a confirmed link and vice
  versa; transfer legs paired or both demoted; tags reference live rows; budgets survive dimension unlinking; history can undo
  every device-visible change, the website's included).
- The relation-repair rule for each device-only relation when incoming website facts invalidate it (for example refund link →
  `status='needs_review'` or unlinked plus a notice; transfer pair → both legs restored to their prior kind plus a notice). Justify the choice
  against simply freezing web facts on linked rows (which breaks settlement and amount corrections).
- Tombstone policy: soft delete (`deleted_at`) plus a history group labelled as the website's change, or hard delete. Say when each applies and
  how it interacts with the trash, undo and re-download (a later re-appearance of the same `remote_id`).
- Failure containment: how one bad row is quarantined and reported instead of aborting the batch, and when `markWebChecked` may
  advance (it must never advance past changes the device did not apply, so that it never silently skips them).
- Concurrency: how writes are guarded against device edits made between read and write (predicates such as
  `AND locally_modified = 0` or an `updated_at` captured at read time; single tags read; or holding the driver's write path).
- Whether the three apply phases should become one transaction. Analyse the intermediate states.
- Batching to stay far below `MAX_STATEMENTS` (set-based DELETE/UPDATE with `IN`/`VALUES`).
- Dimension adoption: an origin flag for name-adopted rows, unlink on website absence, clearing only web copies, case-collision handling.
- Forward compatibility: unknown enums refuse with a clear error.
- The SQLite migration(s) you need (new numbers only) and the compatibility story for older apps and servers.
- A list of rejected alternatives with reasons.

**Phase 1:** a regression suite first. Turn E1, E3 and E4 plus the R3a-08 and R3a-07 scenarios into permanent Vitest tests that fail on
the current code (commit them only together with the fix, or mark them `.fails` with a reference and flip them later). Add a seeded randomized test:
interleave random device operations (link refund, link transfer, tag, recategorize, delete or restore, set project) with random website
states (change kind or amount, delete, rename dimension, delete dimension), apply sync, and assert the invariants plus "sync never
fails permanently".

**Phase 2:** implement the policy in `store.ts`, `webSync.ts`, `ledger.ts` (and the history and migration pieces). Surface per-row sync problems
to the UI instead of the generic "failed" (a minimal, localized notice is enough; follow the existing i18n pattern in
`clients/universal/src/i18n`).

**Phase 3:** batching, enum strictness, cleanup, docs updated (`docs/architecture/device-sync-merge-policy.md` final, and a
short note in any existing sync doc you find).

## 5. Acceptance criteria

- The E1 scenarios: the download succeeds; the website's kind or amount is applied; the refund link is demoted per the policy; the person
  sees a notice; later syncs succeed.
- E3: the deleted copy is soft-deleted or removed per the policy with an undoable history entry, and the device-only partner is not left
  half-linked.
- E4: a device edit committed during the download is never reverted (both passes).
- Dimension absence never clears device-only transactions or deletes device budgets, and case-colliding website rows do not flip.
- A download containing more than 150,000 row changes applies.
- An unknown lifecycle enum is refused.
- The randomized test passes for at least 500 seeds in CI time (keep it under about 20 s).
- `npx tsc --noEmit`, `npx vitest run` (full client suite) and `cargo test` pass. Any new migration passes the checksum/migration tests.
- No change to Rails code, or only additive optional fields with tests.

## 6. What to report at the end

A short report with these sections: IMPLEMENTED (commits with hashes), TESTED (commands and results), DEPLOYED (Development only:
`ops/dev-update.sh status` shows your last commit as deployed; never claim Production), LIVE VERIFIED (none expected), BLOCKED
BY OWNER ACTION (product decisions you made provisionally, for example whether a device kind change should survive a web reclassification,
listed with your default). Include the final design-doc path and any residual risks.
