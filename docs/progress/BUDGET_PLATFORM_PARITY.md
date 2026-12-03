# Budget platform parity (spec §21, §22, §23)

Owner: Budget completion effort, Agent E (`claude-70fccfb2-budget-E`), 2026-12-03. This file is the
platform matrix for the Budgets module: which entry point serves Budgets on each platform, which
backend it talks to, how the environment is selected, and how each cell was verified. "Source exists"
never counts as done: each row names the build or runtime evidence.

## 1. Two ledgers, one contract

| | Device book (Tauri apps) | Website ledger (Web) |
| --- | --- | --- |
| Storage | SQLite on the device: `budgets` (0007), `budget_plans` JSON document per budget (0023: method, lifecycle status, allocations, percentages, goal, contribution, forecast, revisions), personal templates in `settings` `budget_template:*` (0025) | Postgres: `finance_budgets` (method, status, currency, `method_inputs`), `finance_budget_allocations`, `finance_budget_goals`, `finance_budget_revisions`, `finance_budget_templates` |
| Writes | `FinanceStore.ledger.saveBudget/deleteBudget` (ledger.ts), `editBudgetPlan` (budgetPlanning.ts, compare-and-swap on the prior document and limit), `savePersonalTemplate/deletePersonalTemplate` (budgetTemplates.ts, compare-and-swap) | `Finance::BudgetActions` (row lock per budget, one revision per committed change) via `Finance::BudgetsController` and Billie Command |
| Undo / history | device history (`store.record("budget", …)`; history triggers on `budget_plans` and `budget_template:*` settings; `budgets` and `budget_plans` are in history/tables.ts and backup.ts) | `Finance::BudgetRevision` + `BudgetActions#undo_command`; audit events |
| Calculations | `packages/finance-core` (`periodBounds`, `budgetStatus`, `totals`, budget engine/methods) | `Finance::Domain`, `Finance::BudgetEngine` (Ruby port, parity fixtures) |

Synchronization semantics (unchanged, deliberately): budgets are **not** synchronized between the two
ledgers in either direction. The device's website download (`services/webSync.ts`, GET only, enforced by
`test/privacy.test.ts`) carries transactions, categories, dimensions and rules, not budgets; there is no
`client_api` budget endpoint and no pending cloud write for budgets (`pendingCloudWrites.ts` has none). The
only Budget-related sync effect is that deleting a downloaded project also deletes the device budgets on it
(webSync.ts, same as ledger.ts `deleteDimension`; `budget_plans` cascades). The desktop page links to the
website's own budgets with "Edit website budgets ↗" (`WebsiteBookEditor`, `websiteUrl("/app/budgets")` on
`API_ORIGIN`). Budget drafts from Billie (`services/budgetDrafts.ts`) are a website-ledger backend only: the
desktop Plan with Billie panel gets no draft workspace, so a device-book page never writes a website budget.

Parity is enforced by one shared fixture rather than by sharing storage:
`packages/finance-core/fixtures/budget-platform-parity.json` runs through the device path
(`clients/universal/test/budgetPlatformParity.test.ts`: real migrations on sql.js, `FinanceStore`) and the
website path (`test/services/finance/budget_platform_parity_test.rb`: `Finance::BudgetActions`,
`Finance::Budget#status_on`). Both must reach identical results for: period bounds with a custom month start
(10th), category subtree scope (Groceries under Food & dining), project scope, yearly scope, refunds netted,
income and out-of-period rows ignored, the inclusive last day, remaining/over amounts, ok/warning/over levels;
seven create refusals (duplicate scope, zero amount, unknown period, unknown method, alert above 100, alert
below 1, amount at the 10^13 bound) with nothing written; 27 plan operations on a zero-based budget
(allocate, transfer, over-limit, invalid transfers, limit update below/above allocations, goal validation,
contribution before a goal, percentages and over-100%, lifecycle transitions and an invalid one, a no-op
allocation, forecast) with the same accept/refuse outcome and error code, and the same final plan
(allocations, percentages, goal, contribution, status, limit) and revision count. Method-level calculation
parity is Agent B's `packages/finance-core/test/budgetMethodsParity.test.ts` and
`fixtures/budget-methods.json` (c1f39554).

## 2. Platform matrix

Evidence key: **H** = verified at a commit from a `git archive` export (commands in §3); **S** = verified
by reading the build/deploy configuration; **—** = not verified / not true. "Homepage" = the approved
Universal Budgets homepage (compact header + New Budget, persistent Plan with Billie, My Budgets, searchable
Template Library, insights/history). "All methods" = the eight methods selectable and persisted.

| Platform | Budgets entry point | Backend | Env selection and boundary | Homepage | All methods | Env boundary verified |
| --- | --- | --- | --- | --- | --- | --- |
| Local Dev Web (Rails :3000 from the dev-update snapshot) | `/app/budgets` → `Finance::BudgetsController#index`, `app/views/finance/budgets/index.html.erb`; Universal bundle `public/budgets.js` (entry `clients/universal/web/budgets.tsx`, Agent A) | Rails JSON/HTML endpoints of the same origin → `Finance::BudgetActions` → Neon `development` | server-side: `BILLIE_DB_*` marker check, prod endpoint refused in development/test (DATABASE_ISOLATION.md); bundle uses relative endpoints from the host page | at 11ff3ecd: — (legacy form + table). Agent A's integration in progress (see §4) | H (Rails: `Domain::BUDGET_METHODS`, DB check constraint; fixture test) | H (static guard: Budget code names no server; S for DB guard) |
| Cloud Dev Web (Cloud Run `billie-dev-rails`, IAM-private) | same Rails view + committed `public/budgets.js`, baked into the image by `ops/cloud-run/rails.Dockerfile` (`COPY .` + `assets:precompile`) | same, Neon `development` (service.py `dev` target marker) | `ops/cloud-run/deploy_dev.py <sha>`, manual; marker-pinned DB | same as Local Dev Web once deployed at a commit that contains it | same | S |
| Production Web (Cloud Run prod) | same view and bundle at the released commit | Neon production (`ep-raspy-sound`, marker `billieweather-production-…`) | owner-authorized release only (`deploy_prod.py`) | — until a release containing Agent A's homepage | — until released | S |
| Dev Mac (`BillieWeather Dev.app`, `com.billieweather.client.dev`) | `App.tsx` page `budgets` → lazy `pages/Budgets.tsx` (Vite chunk `Budgets-*.js`) | device SQLite under `…/com.billieweather.client.dev/` (migrations 0001–0034 embedded by `src-tauri/build.rs`, incl. 0023/0025); Billie interpretation via `API_ORIGIN` | `ops/install-dev.sh`/`dev-update.sh`: `BILLIE_VARIANT=dev`, `BILLIE_API_URL=http://localhost:3000`, `BILLIE_IDENTITY_URL=http://localhost:8100`; `scripts/tauri.mjs assertVariantOrigins` refuses any non-local origin; `variant.rs` refuses identity mismatch | H for the a12d73e5 Universal page at 11ff3ecd (Vite build contains the Budgets chunk); Agent A's `BudgetsHome` mount in progress | H (all 8 in `PLANNING_METHODS`, persisted in `budget_plans`; fixture test) | H (`budgetEnvironmentBoundary.test.ts`, `variantIsolation.test.ts`) |
| Stable Mac (`BillieWeather.app`, `com.billieweather.client`) | same frontend at the release tag | device SQLite under `…/com.billieweather.client/`; Production origins | `ops/release-build.sh` only (`BILLIE_RELEASE_BUILD=1`, pinned `BILLIE_PROD_API_URL`/`BILLIE_PROD_IDENTITY_URL`, unsets `VITE_BILLIE_*`, scans for dev hosts); `assertStableBuild` refuses local/dev/private hosts with no override; installed by the owner only | — installed Stable is 0.9.0 build 179 (predates this work); 0.9.1 (3ee4df5f) not built by this effort | — until a Stable release | H (guard unit tests); never built or installed here |
| Windows (CI only) | same frontend; NSIS/MSI bundles | device SQLite (same embedded migrations; `build.rs` reads the folder on every OS) | `.github/workflows/universal-client.yml`: `cargo test --locked`, Stable guard must refuse CI, artifact is the Dev identifier (`BILLIE_VARIANT=dev`) against local servers; there is no Windows Stable release pipeline (`release-build.sh` writes a DMG) | same as Dev Mac at the built commit | same as Dev Mac | S (CI config); **blocked at HEAD by the Cargo.lock mismatch below** |

## 3. Verification commands (Agent E, export of 11ff3ecd + Agent E files)

```sh
S=<scratch>/agent-E; git archive HEAD | tar -x -C $S/tree   # node_modules symlinked from the checkout
cd $S/tree/clients/universal
npx tsc --noEmit                                             # exit 0
npx vite build --outDir $S/vite-dist --emptyOutDir           # exit 0; assets/Budgets-*.js present;
grep -c 'budget_template:' $S/vite-dist/assets/index-*.js    # 8: 0023/0025 SQL is in the browser/preview bundle
grep -o 'localhost:3000\|unconfigured.invalid' $S/vite-dist/assets/*.js   # only unconfigured.invalid: a build
                                                             # without VITE_BILLIE_API_URL fails closed
cd ../src-tauri && CARGO_TARGET_DIR=<checkout>/clients/universal/src-tauri/target \
  cargo test --lib -- migrations history                     # 4 passed: migrations_are_exactly_the_folder,
                                                             # sqlx history preserved, history migration atomic,
                                                             # native undo/redo
cd ../ && node node_modules/vitest/vitest.mjs run test/budgetPlatformParity.test.ts \
  test/budgetEnvironmentBoundary.test.ts test/ledger-store.test.ts test/budgetPlanning.test.ts test/backup.test.ts
cd $S/tree && TEST_ENV_NUMBER=_budgetE RAILS_ENV=test bin/rails db:create db:schema:load && \
  bin/rails test test/services/finance/budget_platform_parity_test.rb   # 3 runs, 0 failures
```

## 4. Findings

Closed (b2ebd610):
- The device book clamped `alert_percent` into 1..100 (150 was saved as 100, 0 as 1) and had no upper amount
  bound; `Finance::Budget` refuses both. `LedgerStore#saveBudget` now refuses the same inputs.

Open, owned by other agents or sessions (reported, not edited here):
- **Cargo.lock out of date at HEAD** (since 3ee4df5f "Version 0.9.1"): `Cargo.toml` says 0.9.1, `Cargo.lock`
  still records `billieweather 0.9.0`, so every `cargo … --locked` fails ("cannot update the lock file").
  That breaks the CI Rust tests and the macOS/Windows desktop builds in `universal-client.yml`. Fix = commit
  the one-line Cargo.lock version bump (release owner).
- **Desktop Billie cannot act on device budgets.** `packages/billie-commands/schema/platforms.json` lists no
  `budget.*` operation for desktop, and `src/commands/desktopController.ts` answers "works on the website"
  for them. Web Billie can create/query/delete/allocate/transfer budgets (BillieCommand::Registry). Parity
  needs local `budgets.*` actions in `@billie/commands` + `src/commands/handlers.ts` (Billie Command owners,
  codex-baie-program).
- **Desktop has no Billie draft workspace** (by design of `services/budgetDrafts.ts`: website-ledger only).
  A device-book draft backend would need local draft storage (SQLite migration or `settings` keys) with the
  same expiry/idempotency semantics as `Finance::BudgetDrafts`.
- Validation differences the fixture does not pin yet (both sides refuse or accept differently):
  `Finance::BudgetActions#create` accepts an unknown category name, the device refuses it;
  `#allocate` strips a label with surrounding spaces, the device refuses it; a lifecycle reason longer than
  255 characters is accepted by Rails and refused by the device. (Agent B's files.)
- Neither ledger has stale-write detection on the budget limit update or delete (plan edits and personal
  templates do, on the device by compare-and-swap, on the website by row lock).

## 5. Feature availability (§21)

No Budget method, template, view or Billie capability is gated by plan, tier or entitlement on any platform.
The only gates are the existing module switch (`budgets` module, `App.tsx` `PAGE_MODULES`) and Developer-only
AI Connections, which Budget code never exposes (`budgetEnvironmentBoundary.test.ts` forbids build variables
in Budget sources; `developerAi()` in `scripts/tauri.mjs` keeps the feature out of Stable).
