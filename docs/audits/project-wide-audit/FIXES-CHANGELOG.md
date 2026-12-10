# Fixes changelog

All fixes are in commit **`081aab7d`** on `main` (2026-12-09 ~19:25 CST, via `ops/main-commit.sh`, session `claude-3413dc26`). There are no
branches: AGENTS.md requires main-only development, see OWNER-DECISIONS.md OD-A1. The commit reaches Development automatically. It does
**not** reach Production: the migration release is pinned, and a later normal release would carry it.

| Fix | Finding | Files | Regression test | Before | After |
| --- | --- | --- | --- | --- | --- |
| F1 receipt comma amounts | A09-A10-01 (high, Director-verified, V2 D7) | app/services/finance/receipt_fields.rb | test/services/finance/receipt_fields_test.rb | 6 failures ("12,50" → 1250) | 15 tests pass |
| F2 privacy false refusal | A08-01 (V2 D3: 4.27% of random 64-hex match) | app/services/finance/provider_privacy.rb | test/services/finance/provider_privacy_test.rb | digest flagged sensitive | 3 pass; real card still refused |
| F3 AI error cost ids | A08-05 (V2 D12) | app/services/ai/error.rb, gateway.rb | test/services/ai/gateway_error_usage_test.rb | NoMethodError | 2 pass; gateway_circuit 6 pass |
| F4 workpaper CSV injection | R3b-05 | app/services/tax/workpaper.rb | test/services/tax/workpaper_csv_test.rb | 4 payloads unescaped | 9 pass |
| F5 plural crash at count 1 | A13-01 (+ ask_billie_global found by the new test) | 12 config/locales/*.yml | test/i18n/plural_forms_test.rb | 18 offenders | 2 pass; locale_completeness 58 pass |
| F7 budget transfer replay | A11-03 S2 (V1 C9: real form moved amount twice) | app/views/finance/budgets/_plan, _method_plan, _method_status | test/integration/budget_replay_test.rb | 2 failures | 2 pass; budget_security 26 pass |
| C1 date one day early | A04b-03 (V2 D8) | clients/universal/src/pages/BudgetsHome.tsx | test/r5bUiFixes.test.tsx (TZ=America/Chicago) | 11/30 for 12/01 | 12/1 |
| C2 silent insight failures | A06-01 (V2 D9) | insights/InsightCard.tsx, FeedbackControls.tsx, i18n/insights.ts | r5bUiFixes | not run before (code reading) | pass |
| C3 keyboard legends | A06-03 | CategoriesCharts.tsx, RecurringCharts.tsx, 2 css | r5bUiFixes | not run before | pass |
| C4 stale report results | R3b-01 | reports/Library.tsx, reports/i18n/reports.json | r5bUiFixes | guard removed → 1 fail | 9 pass |

Independent review (R6, raw/R6-review.json) approved every file and found no blocking issues. Non-blocking follow-ups:
- Indian digit grouping ("1,23,456") is now rejected rather than accepted. It is a visible validation error, not a wrong amount. Consider supporting it explicitly.
- The privacy filter could require at least one a-f letter in the 64-hex pattern.
- Library.tsx keeps the failure message until the next submit, and FeedbackControls does not reset `failed` on cancel. Both are cosmetic.
- The `with_expected_version` server bypass when version is blank remains for JSON callers (moderate backlog).

## Second commit (after the cutover window closed, 2026-12-10)
| Fix | Finding | Files | Regression test | Before | After |
| --- | --- | --- | --- | --- | --- |
| F8 inline retry escaping after_commit | A03-A15-01 (high, L4-escalated, Director-verified) | app/models/concerns/finance/journal_source.rb (`rescue StandardError, NotImplementedError`) | test/models/concerns/finance_journal_source_inline_retry_test.rb (real InlineAdapter, simulated Deadlocked) | `NotImplementedError: Use a queueing backend…` escaped after the row committed | 1 test, 2 assertions pass; automatic_posting 4/4, engine_write_paths 7/7 |

This fix reaches Production only if the migration lead adds it to `ops/local-production/release/overlay.json`, because the release is pinned.
Still open: `BillieCommand::RetentionJob` (`retry_on StandardError, wait: 10.minutes`) under :inline. Any error becomes NotImplementedError for the
scheduler caller. That is a backlog item, and FT-5 (durable outbox) covers both.
