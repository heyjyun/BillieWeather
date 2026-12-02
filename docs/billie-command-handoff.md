# Billie Command Engine — state, evidence and handoff (Phases 1–10)

Updated 2026-12-02 by session `claude-3387de7f` (Phases 6–10 plus the outstanding Phase 1–5 items). Design:
[docs/architecture/billie-command.md](architecture/billie-command.md). Security review:
[docs/billie-command/security-review.md](billie-command/security-review.md). Evaluation baseline:
[docs/billie-command/evals-baseline.md](billie-command/evals-baseline.md).

## 1. Phase status

| Phase | Status | Commits |
| --- | --- | --- |
| 1–5 protocol, System 2, execution, live panel, observability | Implemented, tested, in Production since 1b37728 (released by other sessions) | 64462e4 … a5a264e |
| Outstanding 1–5 items: account eligibility, retention hardening + schedule renderer, admin verification, privacy/consent, Web/desktop consistency | Implemented, tested; admin page verified on an isolated fixture | 785e4c3, 5dd3314 |
| 6 System 1 on the server, router, semantic matching, personalization | Implemented, tested, Development-verified | 785e4c3, 5dd3314 |
| 7 learning (sanitizer, samples, discovery, candidates, lifecycle, job) | Implemented, tested | 5dd3314 |
| 8 evals, shadow, promotion, rollback, regression gate | Implemented, tested; baseline measured on the synthetic corpus | 5dd3314 |
| 9 desktop + client API + Ask Billie hand-off | Implemented, tested (vitest/jsdom/real local store); Dev.app build 515 embeds 5dd3314; no GUI run | 5dd3314 |
| 10 performance, security review, tests, Development acceptance | Done (numbers below) | — |
| 10 Production release + authenticated Production acceptance + retention job | Released in d963381 (Demo Master, rails billie-prod-rails-00016-mjk, 2026-12-02 00:01Z); Production acceptance passed; retention job created, trigger paused until the guard entry (305d87e) is released. See §6. | 305d87e |

## 2. Database

Migrations: 20261201140000 (Phases 1–5, in Production) and 20261202100000 (7 tables: rules, rule_events,
preferences, samples, eval_runs, shadow_results, retention_runs). Both additive; rollback = previous image (it runs
on the extended schema). `db/schema.rb` was claimed by `codex-account-sync` throughout: each commit added only these
tables to HEAD's schema (built with `git update-index`) and the same hunk to the working copy, leaving that session's
uncommitted `official_account_sync_runs` change untouched.

## 3. Tests (actual counts)

- Billie Command, client API, revocation, admin, smart-command and i18n suites: **188 tests, 0 failures** (scratch
  `git archive` export, isolated PostgreSQL 18 via `bin/billie-local`, providers mocked; never Neon).
- Full Rails suite: **1596 tests, 1579 pass, 2 skips, 2 failures + 15 errors**, all pre-existing/environmental and
  identical on a clean export (OpenAPI document check; 3 cable listener timeouts; 12 Bullet Train pages needing
  built `application.js` in a git-archive export) except one that this work caused and fixed (revocation coverage
  of the new client routes).
- Universal client (vitest): **1630 passed, 16 skipped**, 1 file failing (`loginTwoFactor.test.tsx`, belongs to the
  2FA removal another session has in progress, uncommitted). Command suites alone: 182 tests pass. `tsc`: only the
  known OCR test error.
- Cloud Run renderer: pytest 7 passed.
- Evals (synthetic corpus v1, heldout 145 cases): status accuracy 0.979, intent precision 1.0, intent accuracy 0.973,
  slot/amount/currency/date accuracy 1.0, **false mutations 0**, foreign-account references 0, negation/hypothetical
  answered locally 100 %, System 2 fallback 17.9 %. Not Production accuracy.

## 4. Performance (measured)

- System 1 parse including trusted context, local test DB: p50 13 ms, p95 35 ms, p99 39 ms (n=120); eval runner
  p50/p95/p99 15/33/102 ms. Target 50–150 ms: met.
- Development (Neon round trips ~25–50 ms each), end-to-end HTTP for System 1 commands: 0.86–3.0 s (first request
  warms up); confirmation 1.6 s.
- System 2 (Development S3 gemini-3.8-flash, measured in Session 1): 1.5–61 s per call — the 1–2 s target is not
  met by that provider/key; System 1 now handles the common commands without it.
- Cost: no provider call for System 1 routes; Development acceptance in this session made no AI call.

## 5. Development acceptance (this session, 5dd3314, synthetic account, AI permission OFF)

| Case | Result |
| --- | --- |
| 1/2 zh/en spending; compare 3 months; net worth; credit-card balances; 15 forecast; 16 navigation; budget query | completed via `system1_server`, no AI |
| 18 negated, hypothetical | refused locally (`unsupported`), nothing saved |
| asset purchase, free-form question | routed to System 2, refused `ai_not_allowed` (permission off) — no provider call |
| 3 quick expense, 10 batch of 3 | confirmation → committed → undone |
| shortcuts page | renders |
| 28 Command Intelligence (isolated fixture: local server on a throwaway cluster, seeded 2FA administrator) | summary, intents/languages/routes, per-user usage, rules with lifecycle, evaluation run (gate passed), retention runs; no command text shown; signed-out redirected |
| Desktop | Dev.app build 515 embeds 5dd3314; on-device behavior covered by vitest only |

Session 1 already covered the System 2 cases (income, transfer clarification, budget, multi-step, duplicate/replay,
wrong token, concurrent confirms) with real System 2 on Development. Not repeated: this session's instruction excluded
commercial AI calls during development testing.

## 6. Production

Production served 1b37728 (Phases 1–5) at the start of this session. `billieweather-58` (owner's other account)
prepares one combined database release of current main, which includes 785e4c3/5dd3314 and migration
20261202100000; this session gave GO with evidence and did not run a parallel release (one release at a time).
Follow-ups requested of the release owner (or this session when asked): create `billie-prod-command-retention`
(`ops/cloud-run/command_retention_job.py`, Scheduler `41 4 * * *` UTC, us-east4), re-point the fx and identity-retention
jobs, and Billie Command Production acceptance. If any of these is still open, it is listed in the final report.

### After the release (2026-12-02 ~00:10Z)

- Production runs d963381 (contains 785e4c3/5dd3314 and migration 20261202100000), released by Demo Master.
- Authenticated Production acceptance on one synthetic Explore Demo account (POST /demo; demo accounts are removed
  within a day; no official or real account used): registry 200; zh/en spending, net worth and credit-card balances
  completed through `system1_server` in 0.6–0.9 s end to end with no AI call; the negated and hypothetical commands
  were refused locally (`unsupported`), nothing saved; "Lunch $12.34 today" asked for the account (options: card,
  checking, savings; no loan) → answered → confirmation → committed → a replayed confirm returned the stored result
  (no second write) → undone; shortcuts page 200; Command Intelligence 404 for a non-administrator.
- Scheduled jobs: `billie-prod-fx` and `billie-prod-privacy-retention` re-pointed to the live Rails digest
  (`identity-retention` already matched the live Identity image). The privacy-retention trigger stays paused: its
  first run and resume belong to its owner (session 594f9375 / the owner), not this session.
- `billie-prod-command-retention` job, invoker binding and Scheduler trigger (`41 4 * * *` UTC, us-east4) created; the
  trigger is **paused** because the Production database guard only admits listed job names and the entry (305d87e)
  is not released yet. After the next release: re-render, PATCH, run once, resume
  (docs/operations/SCHEDULED_JOBS.md). No command data is due before about 2026-12-31 (30-day raw-text expiry),
  so nothing is overdue meanwhile.

## 7. Remaining limitations

1. System 2 latency on the Development key (above); Production S2/S3 latency not measured by this session.
2. Learned rules can reach `shadow` but cannot be promoted until real traffic provides ≥ 30 shadow comparisons and
   ≥ 30 independent samples per family; nothing is fabricated. Active learned rules have no post-activation health
   check yet (only shadow rules are compared).
3. Per-family heldout counts are 1–12 (below the "mature" 30); no `clarify`-labelled cases yet; the router's System 2
   path is not part of the eval (abstain counts as fallback).
4. Cross-user learning is off (no authorization established); sanitization is not a guarantee of anonymity.
5. Desktop: net worth, balances, budgets, forecast, recurring, fixed assets, transfers, edits and deletes are
   website-only; local writes stay local-first (no command sync exists). No GUI run was done.
6. Not registered (no safe service yet): asset/fixed-asset create/update, report generation, batch update.
7. A slow provider opens the shared 15 s Ai circuit breaker for the tier.
8. The web panel does not use `GET /registry` yet; the Ask Billie hand-off uses the widget's own launcher (no API).

## 8. Decisions made without explicit owner approval

- Expenses never use loan/mortgage/investment/receivable accounts; income never goes to cards/loans.
- Suggested personal defaults are never used silently; only confirmed ones fill commands.
- Cross-user learning off; raw command text not stored; personal samples expire after 90 days.
- Retention schedule daily 04:41 UTC through a separate renderer (scheduled_jobs.py was claimed by another session).
- Gate floors set at the measured baseline minus a margin (status ≥ 0.95, intent precision ≥ 0.98, intent accuracy ≥
  0.95, amount/currency ≥ 0.98; zero false mutations).
- Added the commandApi.ts entry to the privacy network allowlist after its claimant released the claim, and the two
  new client routes to the session-revocation coverage list.
- GO for Production given to the release owner of the combined release rather than running a separate release.

## 9. File ownership

All claims by `claude-3387de7f` are released at the end of this session.
