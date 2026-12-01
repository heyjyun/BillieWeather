# Receivables Risk Analysis: handoff to Codex (2026-12-01)

Handed over by Claude session `claude-efa64cb0` (subagent label `claude-efa64cb0-ar`, now stopped). All
`claude-efa64cb0-ar` claims are released. Contract and known issues: [receivables-risk.md](../architecture/receivables-risk.md).

## On main

- `b44ab35`: tables, models, `Finance::Receivables::Analysis`, `baseline-heuristic-v1`.
- `b61bad2`: BAIE explainer with a template fallback, forecast layer, scenarios, backtest harness, client page, docs.
- `e6fb1cc`: the three tabs (Cash-flow Forecast, Receivables Risk, Scenario Analysis), invoice CRUD, write-off, client API, routes.
- `987a5e8`: universal client reads through webSync (another session).
- `afc5658`: the explainer sends only each factor's direction; the client route joins the revocation test (QA session `claude-3923152c-qa`).
- Head at handoff: `b20822d`, 2 commits ahead of origin (neither is a receivables commit).

## Migration and flag

- Migration `20261201100000_create_finance_receivables`: additive, reversible, owner-scoped.
  Applied to Neon development, not to Production.
- Flag `Finance::Receivables.enabled?`: true in development and test; in production only with
  `BILLIE_FEATURE_RECEIVABLES=1`, then restart (the tabs are built at boot). When it is off, routes and the API
  answer 404 and the forecast page is unchanged.

## CI on GitHub (Main CI at 987a5e8)

1. `finance_receivables_test` "explanations use the template without consent and a mocked BAIE call with
   minimized data". It failed on `/Zephyr|INV-7|40\b/` because the payload carried `days_overdue: 40`. The double
   comma in the CI output came from the test's own `.sub`, not from the explainer. `afc5658` removed the raw factor
   values, which probably fixes the failure, but nobody has run it since. An uncommitted, sturdier assertion that
   parses the payload as JSON is in the working tree.
2. `session_revocation_test` "every client API route is covered". Fixed in `afc5658` but not yet re-run locally.

To reproduce, run from a `git archive` export (`bin/billie-local` refuses the main checkout because of `.env`):
`bin/billie-local init`, export `BILLIE_LOCAL_ROOT`, `bin/billie-local test-db db:schema:load`,
`bin/billie-local test test/integration/finance_receivables_test.rb test/integration/session_revocation_test.rb`.

## Uncommitted in the working tree (unverified on Rails; adopt, test, commit)

- Forecast double counting: `analysis.rb` (`HISTORY_DAYS = 365`, recorded collections per day),
  `forecast_layer.rb` (subtracts historical daily collections from the base),
  `_receivables_layer.html.erb` (footnote), new `test/services/finance/receivables/forecast_layer_test.rb`.
- Locales: `receivables.en.yml` quotes the `1_30`/`31_60`/`61_90` keys (real bug: labels fell back to "1 30") and
  reworks the double-count note (`%{amount}`); new `receivables.{es,ja,ko,zh-CN,zh-TW}.yml`.
- The JSON-parsing privacy assertion in `test/integration/finance_receivables_test.rb`.
- Desktop navigation: `clients/universal/src/App.tsx` (Receivables Risk tab under Reports),
  `components/receivables/api.ts`, new `components/receivables/availability.ts` (hidden on 404 or offline),
  `test/receivables.test.tsx`. `tsc` is clean, and `vitest receivables + privacy` passes 41/41. The full vitest
  run was not completed.

Not ours, leave alone: the Ask Billie client and server files (`claude-efa64cb0-ask`),
`config/initializers/sentry.rb`, `test/lib/sentry_initializer_test.rb`, `docs/infrastructure/DOMAIN_AND_CLOUDFLARE.md`.

## Verified results

Earlier runs on isolated PostgreSQL 18: 141/141 (scope plus regressions), and 71/71 on a clean export of
`e6fb1cc`. GitHub CI at 987a5e8 had the 2 failures above. All AI calls in tests are mocked.

## Remaining follow-ups

- A payment doesn't create a ledger transaction.
- There is no undo for a write-off.
- The tab label is English only on desktop.
- Backtesting has no labelled data yet.

## Production

Not deployed. Hand the commit SHA, the migration and the flag to the Release Commander. Never deploy, migrate or
change DNS yourself.
