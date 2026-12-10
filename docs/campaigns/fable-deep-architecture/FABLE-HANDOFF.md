# Fable handoff: nine assignments (F1-F9)

Written by `claude-b2962c5e-handoff` (Opus 5.5) for the next Fable session. Pass 1: 2026-12-10 13:10 CST,
HEAD `a6306a4c`. Pass 2 (after the pre-Fable triage sections land in the WS files) updates statuses, commits and
WIP lists; until then the WS file's `## Pre-Fable triage` section, when present, is more current than this file.
Machine-readable twin: [FABLE-TASK-REGISTRY.json](FABLE-TASK-REGISTRY.json). The lead writes
`FABLE-MASTER-PROMPT.md` from this file.

## How to read this file

**Routing rule (owner amendment, AGENT-BRIEF.md `bb01b232`):** Opus finishes everything it can reliably do now.
Fable takes only parts that meet one of the brief's escalation criteria: competing system-wide financial invariants;
fundamentally uncertain security architecture; complex distributed-state consistency; a cross-subsystem trade-off
with several plausible long-lived solutions; a root cause Opus cannot establish; repeated failed attempts; or a
repair that would be speculative, high-risk redesign. So each F-task below has two lists:

- **Now (Opus/Sonnet, pre-Fable sub-lead under the WS label):** implementation against a design that is already
  written down. No Fable prompt is given for these. If such a part fails repeatedly, it escalates (criterion
  "repeated failed attempts") and the sub-lead records that in its WS file.
- **Fable part:** each with the criterion it meets and the exact technical reason. Only these get a prompt.

**Line numbers** are at HEAD, read with `git show HEAD:<path>`. The working tree differs for every file listed as
WIP; do not trust a line number in a file with uncommitted changes.

**WIP locations.** Uncommitted work is in the tree under the claim label shown (`ops/main-commit.sh claims`). A full
copy taken at 13:02 CST is in `~/.billieweather-dev/campaigns/claude-b2962c5e/wip-20261210T1302/`:
`tracked.diff` (all modified tracked files, base `HEAD` file = `bc152e6b`), `untracked.tgz` (all new files),
`claims.txt`, `status.txt`. To see one workstream's patch: `git diff HEAD -- <its claimed paths>`, or
`grep -n '^diff --git a/<path>' tracked.diff`.

**Common constraints for every Fable session** (AGENT-BRIEF.md applies in full): `main` only, no branch, no
worktree; claim before editing, commit only your paths through `ops/main-commit.sh commit <label> ...`; no push, no
deploy, no Production, no Google Cloud console change, no credential change; test against disposable databases
only (tags `fdNN`); heavy suites through `/private/tmp/claude-501/s/392641121415/scratchpad/bin/test-slot`; a
high-impact change needs a second agent's review and a passing run in a clean `git archive HEAD` export plus the
overlay. Do not edit `ops/local-production/**`, `ops/cloudflare/**`, `docs/campaigns/local-first-production/**`
(migration lead `claude-582ff47d`, other Mac) or Task 01's files (`claude-eeacfe1b`: `fx/ledger_values.rb`,
`account_facts.rb`, `flows.rb`, `materialization*`; `lib/billie_finance_signal.rb` only by the one-line `EXCLUDED`
rule L-1).

## Summary

| F | Topic | Priority | WS | Design written | Now (Opus) | Fable part | Fable readiness |
| --- | --- | --- | --- | --- | --- | --- | --- |
| F1 | Google OAuth security architecture | P0 | WS01 | yes (`google-sign-in-binding.md`, untracked) | client glue, commit server/Rails/native, review | adversarial review of the mobile and web delivery paths only | review-only; can start now |
| F2 | Journal consistency engine | P0 | WS02 | yes (`journal-consistency.md`, untracked) | finish, review, commit outbox + migration `020000` | carrying-value revaluation when an earlier-dated source changes (J6 for non-functional positions) | can start now (design only, no conflict with Opus files) |
| F3 | Distributed client synchronization | P0 | WS03 | yes (`sync-contract.md`, untracked) | PWA-191/192/193/197/198 merge rules, device halves of PWA-199/030, FX archive | server change feed + epoch (FT-6, PWA-077, PWA-200) | can start now (design only) |
| F4 | Registration and credential security | P1 | WS04 | yes (`email-verification.md`, `account-reauthentication.md`) | identity commit, O8 reauth, platform OAuth, CSP | none required; optional: single account-creation authority (PWA-217/218) | no Fable work needed now |
| F5 | Lossless cloud/local transfer | P1 | WS05 | yes (`financial-transfer-contract.md`, untracked) | finish v2, PWA-023 official sync | none required now; v3 limits later | no Fable work needed now |
| F6 | Budget engine and historical integrity | P1 | WS06 | yes (`budget-engine.md` §9-§10) | finish Rails side, wiring | none required; optional: one rollover model (PWA-048/049, FT-8) | no Fable work needed now |
| F7 | Lifecycle and settlement integrity | P1 | WS07 | yes (`transaction-lifecycle.md`, untracked) | finish and commit WS07 + three sub-agent outputs | valuation contract (PWA-001/036/040, FT-2) | blocked on Task 01 reconciliation; design-only start possible |
| F8 | Local production / cloud standby consistency | P0 | WS08 | partly (`FAILOVER_WRITE_INVARIANTS.md`, untracked); **no WS08.md** | write WS08.md, review and commit default-deny fence | epoch gate wiring, Neon read-only role default, boot fence, sync epoch coupling | can start now; output is patches only for ops paths |
| F9 | AI command and credits architecture | P1 | WS09 | yes (`billie-command.md` §4a, `ai-runtime.md` §9, `billie-credits-api.md`) | finish and commit WS09 + credits fork | grounding of model-produced figures (PWA-088/089) | blocked on FIE V2 owner decision; design-only start possible |

## Concurrency and launch order

Fable parts touch few files, because most are design-first. Shared surfaces:

| Shared thing | F-tasks | Rule |
| --- | --- | --- |
| Write-fence epoch (`lib/billie_write_fence.rb`, `billie_release.write_fence`) | F8 (owner), F3 (change-feed cursor epoch), F2 (drain jobs under job guard) | F8 defines the epoch semantics; F3 consumes them. Run F8 first or together with F3 with F3 reading F8's notes |
| `db/schema.rb` / `db/migrate` | F2 (`020000` waiting), F3 (change sequence table, if designed), F7 (`070000` waiting), F8 (none) | prefix rule `202612100NN…` (DEPENDENCY-GRAPH §3); a Fable design adds migrations only after the Opus migrations queued now have landed |
| `finance_transactions` writers | F2 (journal marker), F3 (change sequence), F7 (lifecycle) | F3's change sequence must be written from the same place F2 writes markers (`Finance::JournalSource` overrides) or it misses bulk writes: F3 reads `journal-consistency.md` §3.2 first |
| `app/services/ai/**`, `billie_command/**` | F9 only | FIE V2 branches on the other Mac rewrite `grounding.rb`, `agent.rb` |
| Task 01 (`claude-eeacfe1b`, other Mac) | F7 (valuation, `fx/ledger_values.rb`), F3 (`finance_change_log`), F2 (signal gates the audit) | read, never edit |
| identity-api `main.py`, `config.py` | F1, F4 | both are Opus work now; F1's Fable review is read-only |

Parallel sets (Fable, at most three at a time per brief rule 10 for sub-agents of one session):

1. **Start immediately, in parallel:** F8 (fence and epoch), F3 (change feed; depends on F8's epoch semantics,
   so it starts with the contract and reads F8's notes before fixing the cursor format), F2 (carrying-value
   revaluation; financial-only, disjoint files).
2. **Then, or alongside if capacity allows:** F1 (read-only security review; cheap), F7 valuation contract as a
   design document only (implementation waits for the Task 01 reconciliation with the other Mac).
3. **Only after an owner decision:** F9 grounding (FIE V2 decision), F4 optional single account-creation authority.
4. F5 and F6 have no Fable part now. They return to the Fable queue only if the pre-Fable triage records an
   escalation.

Recommended launch order by risk: F8 → F3 → F2 → F1 → F7 → F9. (F1 is P0 but its design is done and needs only a
review; F8's open items are the only P0 design questions left.)

---

## F1. Google OAuth security architecture (P0, WS01)

**Problem (confirmed).** The app's Google flow gives the assertion or account creation to whoever holds the
`code_verifier`. A consent completed in any browser yields a session for the attacker who started the flow
(device-code phishing), or a new account with the victim's Gmail and the attacker's password. Both variants were
reproduced by WS01 with failing tests at `8948051d`.

**Evidence at HEAD.**
- `services/identity-api/identity_api/google.py:176-189` `start` returns `authorization_url` to any caller.
- `google.py:194-236` `callback` accepts any browser presenting `state`, exchanges, sets `status = 'verified'`.
- `google.py:275-284` `status` returns `outcome` and `email` to the verifier holder.
- `google.py:297` `complete`, `:339` `link`, `:372` `assertion`: verifier is the only proof.
- `app/services/client_api/google_assertion.rb:97` accepts any non-empty `iss` (N-SEC-1).

**Current architecture.** Identity-api polling flow (`/v1/google/flows`, `main.py:375-395`), Rails exchanges the
signed assertion for an app session.

**Done today (design decided, WS01, Fable).** `docs/architecture/google-sign-in-binding.md` (untracked): PKCE held by
the client; callback relays the code to the consenting device; `POST /flows/{id}/code` is the only path to
`verified`; desktop loopback (RFC 8252 §7.3) via `src-tauri/src/google_loopback.rs`; phones private-use scheme
`billieweather://google/callback`; browser same-tab with HttpOnly cookie from `POST /begin`; legacy flow off by
default (`GOOGLE_LEGACY_POLLING_FLOW=false`); Rails pins `iss`. O3 answered: no Google Cloud change needed.
Committed: none. WIP (label `claude-b2962c5e-ws01`, 21 paths): `google.py`, `main.py`, `config.py`, `assertions.py`,
`ratelimit.py`, migration `0008_google_flow_binding.sql`, `tests/test_google_binding.py` (37 pass after fix),
`google_assertion.rb`, `client_api_google_session_test.rb`, `google_loopback.rs`, `lib.rs`, `googleFlow.ts` (+ test),
`Login.tsx`, `GOOGLE_SIGN_IN.md`.

**Now (Opus).** Client glue in WS04's files (`registration.ts`, `Register.tsx`, `privacy.test.ts`; exact list in
WS01.md "Needs"); full identity suite in a clean export; second-agent review; commit; add `snapshot::snapshot_delete`
to `lib.rs` for WS10 in the same window. Also WS04's request: `google.py` passes `password_chosen=bool(password)` and
calls `mark_password_chosen` after `link`.

**Fable part (optional, review-only).** Criterion: fundamentally uncertain security architecture, limited to two
delivery paths the WS01 tests cannot cover: (a) the phone private-use scheme, which any other app can register on
Android and iOS (RFC 8252 §8.1: interception of the redirect); WS01 relies on PKCE, but in this design the code is
relayed and redeemed with the verifier held by the starting app, so the question is whether an intercepting app on
the victim's phone, started by the attacker, gains anything; (b) the browser path's cookie binding under
cross-site navigation and the residual "victim pastes the failed `127.0.0.1` URL to the attacker" (WS01.md). The
output is a written verdict and, if a hole exists, failing tests. No redesign unless a hole is shown.

**Reproduction.** `cd services/identity-api && IDENTITY_TEST_DATABASE_URL=postgresql://localhost/bw_identity_fd01_test uv run pytest tests/test_google_binding.py` (fails at HEAD without the WIP overlay; passes with it).

**Tests.** `tests/test_google_binding.py`, `test_google.py`, `test_assertions.py`, `test_hardening_g7.py`;
`test/integration/client_api_google_session_test.rb`; `cargo test google_loopback`; `npx vitest run test/googleFlow.test.ts`.

**Invariants.** A flow yields an assertion or account only after `/code` succeeds with verifier + state + code from
the starting client; `status` reveals nothing before that; the result page names the account; Rails accepts only
the pinned issuer.

**Dependencies.** WS04 shares `main.py`/`config.py`/`accounts.py`/`schema.py`; identity migration numbers `0008`
(WS01), `0009` (WS04). Release needs a normal release (identity migrations are `schema_paths`), owner-authorized.

**Acceptance.** NIGHTLY_REVIEW.md F1 criteria; Fable review verdict recorded in WS01.md.

**Owner decisions.** Release Identity + Rails with the fix (procedure in `GOOGLE_SIGN_IN.md` "Device binding");
check Production `PUBLIC_URL` (issuer pin); keep `GOOGLE_LEGACY_POLLING_FLOW` unset; claimed HTTPS links later need
Apple Team ID / Android signing fingerprint.

**Sub-workstreams.** Client glue (Sonnet), identity commit + review (Opus), delivery-path review (Fable, optional).

**Fable prompt.**

> You are the Fable reviewer for F1 (Google sign-in device binding) in /Users/jyunzhou/Documents/Developing/BillieWeather.
> Read docs/campaigns/fable-deep-architecture/AGENT-BRIEF.md, then FABLE-HANDOFF.md §F1, then workstreams/WS01.md
> (including any "Pre-Fable triage" section) and docs/architecture/google-sign-in-binding.md. The design is decided
> and implemented (committed or in the tree under claude-b2962c5e-ws01); do not restart it. Your task is an
> adversarial review of two delivery paths only: (a) the phone private-use scheme `billieweather://google/callback`
> against redirect interception by another app (RFC 8252 §8.1), given that the code is relayed and redeemed at
> `POST /v1/google/flows/{id}/code` with the starting client's verifier and state; (b) the browser same-tab path
> (HttpOnly cookie from `/begin`, code in the fragment) and the residual pasted-loopback-URL case. For each, state
> whether an attacker who started the flow can obtain an assertion or create an account, with the exact message
> sequence. If you find a hole, write a failing test in services/identity-api/tests/test_google_binding.py (claim
> it first under label claude-b2962c5e-ws01-fable) and a minimal fix proposal in WS01.md; otherwise record the
> verdict in WS01.md under "Fable review". Do not change Google Cloud, Production or any credential.

---

## F2. Financial journal consistency engine (P0, WS02)

**Problem (confirmed with failing tests, `journal_write_paths_test.rb`, at `94830659`).** Business-book journal
re-posting runs only from `after_commit`, so callback-free writes leave stale postings: trashed expenses stay in
the P&L, superseded receipt entries post twice, recategorized entries keep old accounts. Nothing self-heals
(PWA-012).

**Evidence at HEAD.** `app/models/concerns/finance/journal_source.rb:6` (`after_commit :schedule_accounting_post`,
the only trigger); `app/services/finance/ledger.rb:146`, `:167` (`update_columns` in delete/restore), `:263`
(`update_all` in `apply_ai_categories`), `:709-720` (`BulkInsert` in `bulk`); `receipt_reconciler.rb:105`, `:238`,
`:248`, `:331` (`update_columns` on `superseded_by_id`); `category.rb:334`, `:404` (`update_all` on category);
`statement.rb:26-29`; `categorizer.rb:393`; `transaction.rb:114-118`; `receivable_invoice.rb:254-256`;
`ReconcileBookJob` is enqueued only from `book.rb:16` (switch to Business).

**Done today (design decided, WS02, Fable).** `docs/architecture/journal-consistency.md` (untracked): transactional
outbox; `Finance::JournalSource` records a marker inside the writer's transaction for every Active Record write
method (`update_columns`, `update_all`, `delete_all`, `insert_all`, `upsert_all`, `BulkInsert`); raw SQL and cascades
call `Finance::Accounting::Outbox.mark/mark_book`; drain after commit; sweep + audit (`Consistency`) as safety net,
gated by Task 01's revision; invariants J1-J11 (§6). API published in WS02.md (`43c23437`). WIP (label
`claude-b2962c5e-ws02`, 19 paths): migration `20261210020000_create_finance_journal_outbox.rb` (not yet in
`schema.rb`), `journal_source.rb`, `journal_dimension.rb`, `journal_dirty_source.rb`, `journal_state.rb`,
`pending_accounting_post.rb`, `book.rb`, `statement.rb`, `app/services/finance/accounting/{outbox,consistency}.rb`,
jobs, `config/initializers/finance_journal.rb`, `lib/tasks/finance_accounting.rake`, `lib/billie_finance_signal.rb`
(two `EXCLUDED` lines), tests under `test/services/finance/accounting/` (write paths, outbox, guard, property,
concurrency).

**Now (Opus).** Land migration `020000` + `schema.rb` (claim queue), finish and run the accounting tests in a clean
export, measure bulk import cost before/after (NIGHTLY F2 criterion, WS11 harness `test/performance/`), second-agent
review, commit; schedule line for `finance:accounting:sweep` into WS08's patch set (K10). Prepared tests already written by WS02:
`test/services/finance/accounting/{journal_write_paths,outbox,journal_guard,journal_consistency_property,journal_concurrency}_test.rb`.

**Fable part.** Criterion: competing system-wide financial invariants. `journal-consistency.md` §7 "Limits":
carrying-value entries (transfers, card repayments, receivable payments reducing a non-functional-currency position)
are valued at posting time; when an earlier-dated source of the same position is added or changed later, the
already posted clearing entry is not revalued, so realized FX differs from a rebuild (J6 holds only for
same-currency books). Fixing it trades entry immutability and the "reversal + `:vN`" versioning against
date-order determinism and cost (re-valuing a chain of later entries), and interacts with
`multi-currency-ledger.md` §6 (no periodic revaluation). Several long-lived solutions are plausible (chain re-post
from the earliest changed date; periodic revaluation entries; accept and disclose). Output: decision + contract in
`journal-consistency.md` and failing property tests for the chosen rule; implementation can go to Opus.

**Reproduction.** `TEST_ENV_NUMBER=fd02 bundle exec ruby -Itest test/services/finance/accounting/journal_write_paths_test.rb`
against HEAD application code (with only the test file overlaid) fails per path.

**Invariants.** J1-J11 (`journal-consistency.md` §6). Fable part adds: J6 for non-functional positions, or an
explicit documented exception.

**Dependencies.** Task 01 signal file (one-line, L-1); WS07 lifecycle writes are tracked automatically (no hook);
WS05 `TransferContract::Upload#insert!` and WS10 erasure paths must not use raw SQL without `mark`; PWA-013 FK
cascade (WS07) is a cascade and needs `mark`; `:inline` Production job adapter (PWA-182, migration lead).

**Acceptance.** NIGHTLY F2 criteria (one test per path, safety net, bulk cost measured); Fable part: J6 holds or
the exception is specified, with tests.

**Owner decisions.** Schedule `finance:accounting:sweep AUDIT=20` hourly (patch for the migration lead); a
re-post/drain of existing Business books in Production is a data operation (prepare only).

**Sub-workstreams.** Commit + review (Opus), performance measurement (Sonnet), revaluation design (Fable).

**Fable prompt.**

> You are the Fable agent for F2's open design question in /Users/jyunzhou/Documents/Developing/BillieWeather.
> Read AGENT-BRIEF.md, FABLE-HANDOFF.md §F2, workstreams/WS02.md (including "Pre-Fable triage") and
> docs/architecture/journal-consistency.md, multi-currency-ledger.md. The outbox design is decided and is being
> committed by Opus; do not change it. Resolve §7 "Carrying-value entries are valued when they are posted": when
> an earlier-dated source of a non-functional-currency position is added or changed after later clearing entries
> were posted, realized FX diverges from a rebuild, so J6 holds only for same-currency books. Decide the rule
> (for example: re-post the chain from the earliest changed date under the book lock; periodic revaluation
> entries; or a documented, detected exception), weighing entry immutability and reversal versioning, determinism
> (J6), drain cost on large books, and multi-currency-ledger.md §6. Write the decision, alternatives and invariant
> into journal-consistency.md (claim it under claude-b2962c5e-ws02-fable after the ws02 sub-lead releases it) and
> add failing property cases to test/services/finance/accounting/journal_consistency_property_test.rb that encode
> the rule. Implement only if the change stays inside app/services/finance/accounting/** and passes the full
> accounting suite in a clean git archive export; otherwise leave an implementation brief for Opus in WS02.md.

---

## F3. Distributed client synchronization (P0, WS03)

**Problem (confirmed by reading; PWA-191 also by audit V3 E1 reproduction).** The device download can abort forever
on a refund link (PWA-191), overwrite concurrent device edits (PWA-192), hard-delete edited copies (PWA-193), exceed
the native statement cap (PWA-197), delete name-adopted dimensions and their budgets (PWA-198/019); the
fingerprint misses edits under clock skew between the Mac primary and the Cloud standby (PWA-200); every change
re-downloads the whole ledger (PWA-077).

**Evidence at HEAD.** `clients/universal/src/services/store.ts:1577` `applyWebData` (single batch, snapshot-based
`keepLocal`); `webSync.ts:454` calls it; `src-tauri/src/transaction.rs:23,62,79` `MAX_STATEMENTS = 100_000`;
fingerprint `app/controllers/client_api/v1/finance_controller.rb:26-32` (counts + `maximum(:updated_at)`).

**Done today (design decided, WS03, Fable).** `docs/architecture/sync-contract.md` (untracked): ownership table
(§2) with the overlay rule evaluated inside SQLite's write; per-entity conflict table (§3); refund-link suspension
for PWA-191; trash instead of hard delete for copies with device work; bounded batching (§5); FT-6 requirements
(§9: per-user change sequence + writer epoch, tombstones with retention, `GET …/finance/changes?cursor=`).
Committed: `65318669` (tag length 0038), `11fa2dfc`, `8eddaf10`, `9e606b77`, `9374bb23` (N-H3, outbox replay).
WIP (labels `claude-b2962c5e-ws03`, `-ws03-a`, `-ws03-b`): `webSyncApply.ts` (new), `webSync.ts`, `store.ts`,
`localSettlements.ts`, SQLite `0039_settlement_reversal_memory.sql`, `transaction.rs`, `fxCache.ts`,
`fx_controller.rb`, `SyncNotices.tsx`, tests `webSyncMerge.test.ts`, `webSyncScale.test.ts`,
`client_api_sync_contract_test.rb`, `fx_controller_test.rb`; `patches/ws03/fx-history-wiring.md`.

**Now (Opus).** Finish and commit PWA-191/192/193/197/198 per `sync-contract.md` §2-§5, device halves of PWA-199
(0039) and PWA-030 (WS07.md "Needs"), PWA-035 FX archive, settings keys classified in WS10's `dataManifest.ts`;
review; commit; commit `sync-contract.md` and WS03.md.

**Fable part.** Criterion: complex distributed-state consistency. The server change feed (FT-6; PWA-077, PWA-200).
The sequence must be written in the same transaction as every finance write, including bulk and raw-SQL paths
(so it must share F2's tracking point or a trigger, and `db/schema.rb` cannot carry triggers); the cursor must
carry the writer epoch from the failover fence (F8) so a cursor from another epoch forces a full download; deletes
need tombstones with retention and "cursor too old" semantics; Task 01's `finance_change_log` (per account-month,
default off, owner decision D8) is a candidate building block. Logical replication Mac → Neon means the sequence's
monotonicity across failover/failback is not given. Output: contract (extend `sync-contract.md` §9), schema
proposal (migration prefix `20261210030000`), failing tests for skew and failover cases; device side is already
transport-independent (§9).

**Reproduction.** PWA-200: two writers with skewed clocks editing one row leave `maximum(:updated_at)` unchanged;
write as a Rails integration test that edits a row with `updated_at` earlier than the stored max and asserts the
fingerprint changes (it does not at HEAD).

**Tests.** `webSyncMerge.test.ts`, `webSyncScale.test.ts`, `webSync.test.ts`, `migration0038TagLength.test.ts`,
`schemaConstraintParity.test.ts`, `test/integration/client_api_sync_contract_test.rb`.

**Invariants.** §2 ownership; a download never deletes device work or budgets; a bad row never aborts a download;
(Fable) no change is ever missed by a delta: every committed finance write advances the sequence; cursor from
another epoch ⇒ full download.

**Dependencies.** F8 (epoch), F2 (tracking point), Task 01 change log, WS05 (`statements.sha256` rule, §11), WS10
manifests, WS06 (download never edits budgets). Shared hot files `store.ts`, `ledger.ts`.

**Acceptance.** Now: PWA-191/192/193/197/198 tests pass; Fable: feed contract that satisfies the three properties of
§9 with tests showing skew and epoch change force correctness.

**Owner decisions.** Enabling Task 01's change log (D8); whether a change feed is worth a schema change now.

**Sub-workstreams.** Merge rules (Opus), FX archive + parity (Sonnet), change feed (Fable).

**Fable prompt.**

> You are the Fable agent for F3's change feed in /Users/jyunzhou/Documents/Developing/BillieWeather. Read
> AGENT-BRIEF.md, FABLE-HANDOFF.md §F3 and §F8, workstreams/WS03.md (including "Pre-Fable triage"),
> docs/architecture/sync-contract.md (§9 is your starting point), journal-consistency.md §3.2 (how every Active
> Record write is already tracked), FAILOVER_WRITE_INVARIANTS.md, and docs/audits/project-wide-audit/FABLE-PROMPTS/FT-6-sync-change-feed-delta-protocol.md.
> The download merge rules are being finished by Opus; do not change them. Design the server change feed:
> a per-user monotonic change sequence written in the same transaction as every finance write (bulk and raw SQL
> included; reuse the JournalSource tracking point or justify another), a cursor that carries the write-fence epoch
> so a cursor from another epoch forces a full download, tombstones with retention and "cursor too old", and
> `GET /api/client/v1/finance/changes?cursor=`. Account for logical replication Mac primary → Neon standby and
> failback. Decide whether Task 01's finance_change_log is reused. Write the contract into sync-contract.md §9
> (claim under claude-b2962c5e-ws03-fable after the ws03 sub-lead releases it), add failing tests for clock skew
> (PWA-200) and epoch change, and propose an additive migration with prefix 20261210030000 (claim db/schema.rb
> only when you add it). Do not edit ops/local-production or Task 01 files.

---

## F4. Registration and credential security (P1, WS04)

**Problem (confirmed with a failing test at `8948051d`).** Pre-account takeover: an attacker registers the victim's
address; the victim's link click verifies the attacker's registration; the attacker completes it with their own
password (NIGHTLY F3). Related: account deletion without password for accounts that chose one and later linked
Google (O8, N-ACCTDEL); platform OAuth tokens (O1); `/api/v1` cookie without CSRF; minimal CSP.

**Evidence at HEAD.** `services/identity-api/identity_api/registration.py:191,219` (secret to the registering
client), `:248-279` `verify` (one click → `verified`, supersedes others), `:303` `complete` (secret only);
`app/services/account_deletion.rb:20` `password_required?`.

**Done today (design decided and partly committed, WS04, Fable).** Registration becomes `verified` only when one
request carries both the registration secret and mailbox proof (link token or 8-digit code `HMAC(key, token)`);
contract in `docs/architecture/email-verification.md`; reauthentication in `account-reauthentication.md` (untracked).
Committed: `e6dd964e` (website), `42806550` (app code entry), `e681a454` (Rails columns `password_chosen_at`,
`reauth_*`), `81eb249d` (record). WIP (label `claude-b2962c5e-ws04`, 86 paths): identity `registration.py`,
`tokens.py`, `devices.py`, `mailer.py`, `email_templates.py`, `accounts.py`, migration `0009_registration_client_proof.sql`,
tests (`test_registration_ownership.py` 22 pass in scratch); main.py edit scripted at
`/private/tmp/claude-501/s/392641121415/scratchpad/fd04/apply_main.py`; reauthentication (`recent_authentication.rb`,
`google_reauthentication.rb`, views, locales), platform OAuth revocation (`platform_oauth_revocation.rb`, rake),
CSP report-only (`lib/billie_csp_report_only.rb`), `api_v1_session_cookie_test.rb`.

**Now (Opus).** Everything listed: commit identity side after WS01 frees `main.py`, reauthentication, platform
OAuth isolation and revocation procedure (prepare only), CSP, review sub-agent B/C outputs, second-agent review.

**Fable part.** None required. Optional, after an owner decision: PWA-217/218 (identity-api and Rails duplicate
account-creation and lockout logic, kept aligned by tests only). Criterion: cross-subsystem trade-off with several
plausible long-lived solutions (identity-api as sole authority; Rails as authority with identity as a front;
shared specification with contract tests). Not urgent; no prompt now.

**Tests.** `tests/test_registration_ownership.py`, `test_registration.py`, `test_verification_bypass.py`,
`test_accounts_password_provenance.py`; Rails `email_verification_page_test`, `web_sign_up_verification_test`,
`sensitive_action_reauthentication_test`, `platform_oauth_isolation_test`, `platform_oauth_revocation_test`;
vitest `register.test.tsx`.

**Owner decisions.** O1 (revoke platform OAuth rows: Production data operation), O7, O8 backfill (none chosen:
NULL = unknown), release of identity migration `0009`. Accepted residual: PWA-220 per-address cap.

---

## F5. Lossless cloud/local financial transfer (P1, WS05)

**Problem (confirmed).** Transfers drop lifecycle and FX denomination: cancelled/pending/reversed rows become posted,
EUR rows are booked in the statement currency (NIGHTLY F5). Admin official-account sync drops lifecycle (PWA-023;
OD-A2: do not run it).

**Evidence at HEAD.** `clients/universal/src/services/transfer.ts:39-45` `readCloud` copies date, description,
amount, category, flags, kind, original description only; `store.ts:1339` `exportData`; `cloudUpload.ts:32`;
`app/controllers/client_api/v1/finance_controller.rb:289` `parse_row`, `:74` `create_statement`.

**Done today (design decided, WS05, Fable).** `docs/architecture/financial-transfer-contract.md` (untracked): version
2 contract; a destination stores what the source states or refuses the whole statement with a reason; negotiation
via `transfer_contract` in `GET …/finance`; version 1 kept for old apps. This answers O5 within the architecture
(carry faithfully, otherwise refuse) instead of choosing one option. Committed: `24d730d0` (record). WIP (label
`claude-b2962c5e-ws05`): `transfer_contract.rb`, `financialTransfer.ts`, `cloudTransferRead.ts`, `cloudUpload.ts`,
`transfer.ts`, `official_account_sync/`, tests `financialTransfer.test.ts`, `client_api_transfer_contract_test.rb`,
`official_account_sync_lifecycle_test.rb`, `ACCOUNT_DATA_SYNC.md`. Needs a short claim on `finance_controller.rb`
(WS04 holds it) and `store.ts#exportData`.

**Now (Opus).** Finish, replace `reconcile!`'s `update_columns` with `Finance::Lifecycle.suggestion!` (WS07),
resolve C-18 (`ImportPlan#insert!(…, settle: false)`), register `cloudTransferRead.ts` in `privacy.test.ts`, review,
commit. PWA-024/025 parity items are Opus (FT-7).

**Fable part.** None now. §9 "Limits" (shared settlements across statements, cross-currency transfer links without
portable `fx_details`) are known refusals, not defects. Return to Fable only on escalation.

**Owner decisions.** O5 is answered by the contract unless the owner wants refusal only; OD-A2 stands until PWA-023
is committed and verified.

---

## F6. Budget engine and historical integrity (P1, WS06)

**Problem (confirmed by probes).** Rename empties budgets (scope and allocation lines keep the old name); remove
destroys a budget with its history; `close_due_periods` freezes spent and carry on the 1st before late data
(NIGHTLY F4).

**Evidence at HEAD.** `app/models/finance/category.rb:334-341` (`rewrite_name!` rewrites `finance_budgets.category`
only), `:393-425` (`remove!`, `budget.destroy!` at `:414`); `budget_scopes.rb:31,101` (name-keyed scope match);
`budget_history.rb:116-138` (`close_due_periods` writes `spent`/`carry_out` once with `status: "closed"`).

**Done today (design decided, WS06, Fable).** `docs/architecture/budget-engine.md` §9 (D1: name-keyed references,
one transactional rewrite, "a reference follows the entries it counted", nothing destroyed, schema guard) and §10
(D2: immutable closed rows + versioned restatements; grace period kept as alternative behind
`BILLIE_BUDGET_CLOSED_PERIOD_POLICY`, default `restatement`). Committed: `6eef3936` (migration `060000`),
`6d2c30c5` (device side). WIP (label `claude-b2962c5e-ws06`): `budget_category_references.rb`, `budget_close_policy.rb`,
`budget_restatements.rb`, `budget_period_restatement.rb`, `budget_history.rb`, `budget_scopes.rb`, `category.rb`,
`budget_period.rb`, `budget_maintenance_job.rb`, finance-core `src/budget`, fixtures and tests.

**Now (Opus).** Finish and commit Rails side, tests (`budget_category_references_test.rb`, `budget_restatements_test.rb`,
finance-core `budgetCategoryRewrite.test.ts`, `budgetRestatement.test.ts`), review; PWA-048/049 (FT-8, Opus by the
audit's own routing).

**Fable part.** None required. FT-8 rollover unification is rated Opus by the audit; escalate only if the Rails and
TS engines disagree in ways a contract cannot settle.

**Owner decisions.** O4: the implementation defaults to `restatement`, the nightly review recommended a grace period,
and spec §7 said closed history is immutable. Owner confirms the default (both are implemented). Scheduling
`BudgetMaintenanceJob` (patch to migration lead).

---

## F7. Financial lifecycle and settlement integrity (P1, WS07)

**Problem (confirmed with failing tests, 13 of 14 in `transaction_lifecycle_test.rb` before repair).** Receipt match
supersedes a settled entry (PWA-195); reversal does not restore prior lifecycle (PWA-199); re-import revives trashed
rows (PWA-030); typed entry and bank row both count (PWA-028); recurring guard vs unique index (N-FIN-2);
`ON DELETE SET NULL` nulls `user_id` (PWA-013); net worth ignores currency subledgers (PWA-022); forecast double
counts (PWA-046/047); base currency has two sources (PWA-001).

**Evidence at HEAD.** `receipt_reconciler.rb:316-331` (`link!` supersedes with no settlement check);
`duplicate_detector.rb:31` (stored rows exclude trashed); `db/schema.rb:3307` (composite FK `on_delete: :nullify`
without column list); `fx/portfolio.rb:25-74` (no subledger read); `cash_flow_forecast.rb:110-123`.

**Done today (design decided, WS07, Fable).** `docs/architecture/transaction-lifecycle.md` (untracked): three
dimensions, `Finance::Lifecycle` sole writer of lifecycle columns + static scan test, `Finance::LedgerInvariants`
(17 invariant codes, §5), identity rules (§6). Committed: `94830659` (PWA-156 column), `aec92d62` (PWA-099),
`bbb441dc` (PWA-101), `01fb7026` (PWA-046 part 1). WIP (label `claude-b2962c5e-ws07`, 68 paths): `lifecycle.rb`,
`ledger_invariants.rb`, `ledger.rb`, `receipt_reconciler.rb`, `duplicate_detector.rb`, `import_plan.rb`,
`settlements/`, `settlement_allocation.rb`, migration `20261210070000` (waiting for `schema.rb`), receivables
(sub-agent `fd07a`), `fx/portfolio.rb` + `native_balances.rb` (`fd07c`), `cash_flow_forecast.rb` +
`recurring_forecast_occurrences.rb` (`fd07b`); prepared FK patch `patches/ws07/PWA-013-set-null-column-list.md`.

**Now (Opus).** Land `070000`, finish and commit the choke point and the three sub-agent outputs, review each (the
three sub-agents' outputs are unreviewed), answer C-18 for WS05, hand PWA-013 deletion order to WS10.

**Fable part.** Criterion: competing system-wide financial invariants, plus a cross-campaign constraint. The
valuation contract (PWA-001 two sources of base currency, PWA-036 rate-sheet age bound for net worth, PWA-040
rounding by reporting currency; audit FT-2, `docs/audits/project-wide-audit/FABLE-PROMPTS/FT-2-valuation-contract.md`).
It must reconcile ledger valuation (Task 01's `fx/ledger_values.rb`, other Mac, not editable here), net worth
(`Fx::Portfolio`), reports and the device, each with different missing-rate and staleness semantics (PWA-002 lists
about seven conversion paths). Start as a design document only; implementation waits until Task 01 is reconciled
with this clone (CONFLICT-REGISTER part B).

**Owner decisions.** PWA-013 constraint change (not additive; prepared patch); Task 01 status (resume or release).

**Fable prompt.**

> You are the Fable agent for F7's valuation contract in /Users/jyunzhou/Documents/Developing/BillieWeather. Read
> AGENT-BRIEF.md, FABLE-HANDOFF.md §F7, workstreams/WS07.md (including "Pre-Fable triage"),
> docs/architecture/transaction-lifecycle.md, multi-currency-ledger.md, global-currency-fx.md,
> docs/audits/project-wide-audit/FABLE-PROMPTS/FT-2-valuation-contract.md and docs/campaigns/task-01/ (read only).
> The lifecycle work is being finished by Opus; do not change it. Write one valuation contract that settles
> PWA-001 (base/reporting currency has two sources and ~10 "USD" fallbacks), PWA-036 (net worth accepts a rate
> sheet of any age) and PWA-040 (rounding to 2 places regardless of currency), across ledger valuation (Task 01's
> fx/ledger_values.rb, which you must not edit), Fx::Portfolio, reports and the device. State the invariants and
> the missing-rate/staleness semantics, list each conversion call site and what changes, and write failing tests
> for the cases that do not need Task 01's files. Put the contract in docs/architecture/valuation-contract.md
> (new; claim it under claude-b2962c5e-ws07-fable) and a summary in WS07.md. Implementation of the Task 01 parts
> waits for the reconciliation with the Production Mac.

---

## F8. Local production and cloud standby consistency (P0, WS08)

**Problem (partly confirmed by simulation).** Write ownership between the Mac primary (PostgreSQL 18) and the Neon +
Cloud Run standby is enforced by the application for most cloud paths; several paths escaped the fence (GET that
writes, request threads, in-process async jobs, console/rake on standby); the runtime role can move the fence row
backwards; the epoch gate exists but nothing calls it; after an unclean stop PostgreSQL is writable before the
agent closes the fence. Operations gaps: PWA-166/167/168/169/170 (alerts, RPO, SPOF, break-glass).

**Evidence at HEAD.** `lib/billie_write_fence.rb:32` (`FOR SHARE` check), `:59` `with_epoch`, `:68` `check!`,
`:89` `begin_db_transaction` (fenced only when an epoch is in context); `lib/billie_standby.rb:46,71`. The
simulation and its 19 scenarios (14 PASS, 5 BOUNDARY) are in `FAILOVER_WRITE_INVARIANTS.md` ("L7", "L8", "L9",
"N5", "N6b").

**Done today (WS08, Fable).** Invariants I1-I6 and the default-deny contract in
`docs/architecture/FAILOVER_WRITE_INVARIANTS.md` (untracked). **There is no WS08.md** (claimed, never written).
WIP (label `claude-b2962c5e-ws08`): `lib/billie_write_fence.rb` (+75), `lib/billie_standby.rb`,
`lib/billie_job_guard.rb` (lease re-read at BEGIN), `config/initializers/zz_billie_standby.rb`,
`zz_billie_job_guard.rb`, tests `billie_write_fence_escape_test.rb` (13 tests), `billie_standby_test.rb`,
`billie_job_guard_test.rb`; patches `patches/ws08/01-neon-fence-hardening.{md,sql}` (monotonic trigger; role
read-only default), simulation `patches/ws08/sim/two_cluster_sim.py`.

**Now (Opus).** Write WS08.md from the doc and the diff (scope, decisions, tests, owner decisions); run the three
Rails tests and the simulation in disposable clusters; second-agent review of default deny (it changes behaviour of
every standby process); commit; collect schedule lines from WS02/WS06/WS09 into one patch (K10). These lib files
are also patched by the migration lead (CONFLICT-REGISTER part A): keep the diff small and list it.

**Fable part.** Criterion: complex distributed-state consistency. (1) Wire the epoch gate (`assert_write_epoch`,
L8) or establish that the session default plus coordinator is sufficient: local web requests currently have no
application epoch check. (2) The Neon role default `default_transaction_read_only = on` (patch 01 part 2) requires
every fenced write outside a transaction (`update_all`, `insert_all`, cache-store counters, identity autocommit
rate-limit counters) to be wrapped; decide the application change and prove no write path fails in failover-write.
(3) Boot-time fence after an unclean stop (L9; cluster start script is migration-owned). (4) The epoch semantics F3's
cursor will consume. (5) Break-glass promotion when the Mac is down under FileVault (PWA-167): procedure only. All
ops changes are patches in `patches/ws08/`; real failover and routing are owner-only.

**Invariants.** I1-I6 (`FAILOVER_WRITE_INVARIANTS.md`).

**Dependencies.** Migration lead `claude-582ff47d` (owns `ops/local-production/**`, `fence.py`, schedules; C11
window until ~2026-12-11 01:00 UTC); F3 (epoch in cursor); F2/F6/F9 jobs under the job guard; WS11 request timeout
vs streamed bodies.

**Owner decisions.** Apply patch 01 part 1 (trigger, safe) on Neon; part 2 only after the application change;
GPG key escrow (PWA-166); off-machine alerting (PWA-168).

**Fable prompt.**

> You are the Fable agent for F8 (write ownership between the local primary and the cloud standby) in
> /Users/jyunzhou/Documents/Developing/BillieWeather. Read AGENT-BRIEF.md, FABLE-HANDOFF.md §F8,
> docs/architecture/FAILOVER_WRITE_INVARIANTS.md, docs/campaigns/fable-deep-architecture/patches/ws08/ (patch 01
> and sim/two_cluster_sim.py), docs/campaigns/local-first-production/FAILOVER_PROTOCOL.md (read only), and
> workstreams/WS08.md if the pre-Fable sub-lead has written it. The default-deny fence in lib/billie_write_fence.rb,
> billie_standby.rb and billie_job_guard.rb is being reviewed and committed by Opus; build on it. Decide and
> specify: (1) whether and where the epoch gate (assert_write_epoch, boundary L8) must be called on the local side;
> (2) the application change that makes the Neon role default `default_transaction_read_only = on` safe (wrap
> fenced writes issued outside a transaction, including cache-store and identity rate-limit counters), with a
> test that enumerates such write paths; (3) the boot-time fence after an unclean stop (L9) as a patch for the
> migration lead; (4) the epoch semantics a sync change-feed cursor (F3) may rely on; (5) a break-glass procedure
> for PWA-167. Extend the invariants doc, add scenarios to the simulation, write Rails tests, and put every change
> to ops/local-production, ops/cloudflare or the fence SQL in patches/ws08/ only. Use label
> claude-b2962c5e-ws08-fable. Never touch a live database, Neon, Cloudflare or the Production Mac.

---

## F9. AI command and credits architecture (P1, WS09)

**Problem (confirmed, several with failing tests).** Agent read-only switch not enforced at confirm for text-tool
plans; committed changes reported as failed; no wall-clock budget across rounds; desktop replay without plan;
Ask Billie double billing on retry; commentary privacy filter is a denylist; credits: revoking a grant strands
reserved units, reaper and expiry never scheduled; model-produced figures reach people unverified (PWA-088/089).

**Evidence at HEAD.** `app/services/billie_command/gateway.rb:144` (read-only check only when
`route == "agent"`), `:705` (origin from route); `app/services/billie_credits/accounting.rb:110` `revoke_grant!`,
`:147` `expire_reservations!`, `:160` `expire_grants!` (nothing schedules them).

**Done today (design decided, WS09, Fable).** `billie-command.md` §4a (origin column, confirm re-checks, post-commit
best effort, interpret replay), `ai-runtime.md` §9 (`Ai::Deadline`: 90 s agent, 75 s System 2; no rack-timeout),
`billie-credits-api.md` "Durable accounting semantics" (buckets, invariants 1-7, revocation with open holds,
metering contract, maintenance). Committed: `c0ebef3c` (migration `090000`). WIP (labels `claude-b2962c5e-ws09`,
`-ws09-a`): `app/services/ai/**` (`deadline.rb`), `billie_command/**`, `billie_credits/{accounting,maintenance,metering}.rb`,
`app/jobs/billie_credits/`, `ask_billie*.rb`, `reports/commentary.rb`, `SCHEDULED_JOBS.md`, `commandApi.ts`, tests
(`gateway_confirm_integrity_test.rb`, `deadline_test.rb`, `open_holds_test.rb`, `ledger_property_test.rb`,
`metering_test.rb`, `concurrency_test.rb`, `ask_billie_in_flight_test.rb`, `commentary_test.rb`, BAIE F-1 assertion).

**Now (Opus).** Finish, review (credits fork and Sonnet `commandApi.ts` outputs are unreviewed), commit, release
`SCHEDULED_JOBS.md` (C-05), credits maintenance schedule line into WS08's patch; WS11's `X-Billie-Deadline-Ms`
adoption (C-22); PWA-091/092/183.

**Fable part (blocked on an owner decision).** Criterion: cross-subsystem trade-off with several plausible
long-lived solutions. Grounding of model output with financial figures (PWA-088: `Ai::Grounding` accepts invented
figures; PWA-089: AI Insights / Ask Billie figures unverified outside the agent path). The FIE V2 branch
`fie-v2-baie` (other Mac, dormant, not merged) rewrites grounding (`evidence.rb`, `numeric_guard.rb`,
`verification.rb`); a second design here would conflict with it. Owner decides first: merge FIE V2's approach,
or design here. Credits wiring to request paths is a product decision (feature off in Production).

**Owner decisions.** FIE V2 future (O1-O6/P1-P5 of that campaign); credits stay off; schedule the maintenance job
when credits are enabled.

**Fable prompt (use only after the owner decides FIE V2's fate).**

> You are the Fable agent for F9's grounding question in /Users/jyunzhou/Documents/Developing/BillieWeather. Read
> AGENT-BRIEF.md, FABLE-HANDOFF.md §F9, workstreams/WS09.md (including "Pre-Fable triage"),
> docs/architecture/ai-runtime.md, billie-command.md and the owner's decision on the FIE V2 branches. Design how
> every financial figure in model output (agent answers, AI Insights, Ask Billie, report commentary) is verified
> against tool or ledger evidence before it reaches a person (PWA-088 unit multipliers and date parts accepted as
> figures; PWA-089 unverified paths). If the owner chose FIE V2's approach, specify how to bring its evidence /
> numeric_guard / verification design onto main without a second mechanism. Write the contract into
> ai-runtime.md, failing tests under test/services/ai/, and an implementation brief for Opus. Label
> claude-b2962c5e-ws09-fable; claim before editing; WS09's claims on app/services/ai are directory-wide, so
> coordinate through WS09.md.

---

## Pass 2 checklist (for this file's author, ~15:00-15:30 CST)

For each WS file: read `## Pre-Fable triage`; move committed items from "WIP" to "Committed" with shas; drop "Now"
items the verification lead confirmed in `PRE-FABLE-VERIFICATION.md`; add any part a sub-lead escalated to Fable
with its criterion; update FABLE-TASK-REGISTRY.json statuses; re-check that WS08.md exists.
