# Owner decisions: project-wide audit

## OD-A1: Git isolation for audit fixes (decided by the Director, can be reversed by the owner)

**Conflict:** The campaign prompt asks for isolated worktrees and `audit/*` branches. AGENTS.md and CLAUDE.md say
main-only: no branches or worktrees unless the owner explicitly authorizes them for a task. The hooks also enforce it:
`reference-transaction` refuses any branch that is not listed in `billie-coordination/allowed-branches`, and agents may
not edit that file. The migration campaign also has an open owner decision C (no worktrees).

**Options:**
1. Follow the project rules (chosen). L1 fixes go to `main` in a few batched, small commits through
   `ops/main-commit.sh`. Each fix touches only unclaimed paths and is tested first. None land while the cutover window
   is open. Consequence: every batch triggers a Development rebuild. Production is unaffected because the release is
   composed from pinned commits and a push to main never deploys.
2. Owner adds `audit-*` to `allowed-branches` and authorizes a worktree. Fixes then wait on a branch until an integration
   process merges them. Consequence: more isolation, but a merge step that no one currently owns.
3. Keep fixes as patch files under `patches/` without committing. Consequence: no Dev rebuilds, but the fixes rot and
   are easy to lose.

**Recommendation:** 1. **Blocked work if the owner rejects it:** only the commit step of Round 5.

## Open decisions
(New entries are appended as rounds produce them.)

## OD-A2: OfficialAccountSync must not be run until fixed (urgent caution, not blocking the migration)
Verifier V1 confirmed A04a-02 with a test probe. The admin official-account sync (app/services/official_account_sync, Admin::AccountSyncController)
turns settled and pending rows into live posted rows on import: in the probe, the live count went from 2 to 3 and the sum from -70 to -120. Its own post-apply
check still passes. Scope: developer-only, four official @billieweather.com accounts. It is not used by the Production migration (Director grep).
**Recommendation:** do not run an official-account sync until this is fixed (L2, moderate backlog). Option: disable the admin action now
behind a guard (L1, small). **Owner decision needed:** disable now, or only note it? The audit defaults to note-only.

## OD-A3: Pin Node in mise.toml (recommended: yes)
`mise.toml` pins only Ruby, and `.nvmrc` says 24.15.0. On this Mac the default `node` is 26.13.1, and on Node 26, 17 Vitest tests in 3 suites fail
in setup (localStorage). Agents and developers then get false failures. **Recommendation:** add `node = "24.15.0"` to mise.toml. It is shared
tooling, so it was not changed without you. Blocked: nothing; this is a workaround documented in TEST-AND-VERIFICATION-REPORT.md.

## OD-A4: Delete dead code `Finance::FeedbackLoops` and `CUSTOM_CATEGORY_MAX`? (recommended: yes, after the BAIE owner agrees)
V2 confirmed that neither has a static reference. FeedbackLoops came from a BAIE recovery commit, so confirm it is not planned for re-use.

## OD-A5: Remove 3 unused root npm dependencies? (recommended: yes, in a quiet period)
@esbuild-plugins/node-globals-polyfill, postcss-nested and @neon/env (V2 PARTIAL: unreferenced in the repo, but a theme-gem require can't
be fully excluded). It needs `yarn remove`, which regenerates yarn.lock, plus a Dev build check. Not done during the migration.

## OD-A6: Number separators for es/ja/ko/zh locales (A13-05)
There is no `number.*` locale data, so `number_to_currency` uses en separators in every locale. Spanish convention is "1.234,56".
Options: (a) add locale number formats, so es shows "1.234,56"; (b) keep "1,234.56" everywhere for consistency with the client.
**Recommendation:** (a) for es only, after checking the client's Intl output so web and app agree.

## OD-A7: Launch Fable tasks
FABLE-TASK-BACKLOG.md ranks 11 tasks. 4 are recommended for Fable (FT-1 sync merge semantics, FT-2 valuation contract,
FT-4 design + phase 1, FT-6 design only, which is blocked by the migration topology and Task 01). **Recommendation:** start FT-1 first, after the cutover
is stable (C11), then FT-2 once Task 01's status (stale claims by claude-eeacfe1b) is resolved by you. Each prompt is standalone.

## OD-A8: Task 01 stale claims (owner only)
claude-eeacfe1b holds 37 claims (db/schema.rb, finance/materialization, account_facts, fx/ledger_values…), inactive since 2026-12-08 16:41.
They block FT-2, the receivable idempotency migration (A14-01) and the FK `SET NULL (col)` fix (A03-A15-03). Only you can resume Task 01 or
authorize `admin-release`. The audit never releases another session's claims.

## OD-A1 status
Applied as recommended: commit 081aab7d on main. No branches.
## OD-A2 status
Pending: the audit defaults to note-only. The action stays usable until you decide.

## OD-A9: Ship the audit fixes to Production? (recorded 2026-12-10)
The migration lead will **not** add `081aab7d` / `82243f10` to the Production release on its own: the manifest admits only infrastructure overlays,
and shipping app fixes is a Production change you have not authorized. It is tracked as an owner decision in
docs/campaigns/local-first-production/STATE.md "Next actions" item 6 (commit 2ebb70ca).
- **Option A (recommended): approve both as overlays.** They get a scratch rehearsal before C12, so the standby images match. Production then gets
  the receipt "12,50"→1250 fix, the budget transfer replay fix, the Ask Billie false refusal fix and the inline-retry 500 fix, among others.
- **Option B: wait for the next normal release.** Production keeps these defects until then. All of them are rare or user-visible, and none corrupts stored data
  silently, except "12,50" typed on the web receipt form.
