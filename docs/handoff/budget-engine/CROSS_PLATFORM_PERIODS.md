# Budget period kinds across platforms (investigation, 2026-12-05)

Written by `claude-aca61274-budget` against `main` at `c022ecd2`. Companion to
[`PERIOD_RELAXATION_REVIEW.md`](PERIOD_RELAXATION_REVIEW.md). Read-only investigation plus one small fix that
ships inside the (not landed) change set; nothing here changes `main` code.

## 1. Answer in one paragraph

The website stores nine period kinds (`daily weekly biweekly month quarter year custom_range one_time
until_goal_reached`, after the relaxation migration lands). The Tauri device book stores `month` and `year` only,
by design and in several places. **Budgets are not synchronised between the two ledgers in either direction**, so a
Web-created weekly or quarterly budget never reaches the Desktop: nothing is lost, rejected or crashed, because
nothing is sent. This was already documented (`docs/progress/BUDGET_PLATFORM_PARITY.md`, "Synchronization
semantics"). I re-verified it from the code and added a test that pins the device-side refusal. One real, small gap
exists only on the Web after the relaxation lands (the draft workspace period picker). It is fixed in the patch.

## 2. How a budget could reach the device (all paths checked)

| Path | Carries budgets? | Evidence |
| --- | --- | --- |
| Website download (`clients/universal/src/services/webSync.ts`) | No | GET only (enforced by `test/privacy.test.ts`). It fetches the summary, statements, categories, merchants, projects, tags and tag rules. No `/budgets` call exists, and `app/controllers/client_api/v1/finance_controller.rb` has no budget action. `config/routes.rb` exposes budgets only under the signed-in Web session (`resources :budgets`). |
| Device to website upload | No | Nothing on the device is uploaded. `local_databases_controller.rb` receives a name, a size and four counts (statements, transactions, rules, size). There is no budget field. |
| Backup and restore (`services/backup.ts`) | Device to device only | SQLite to SQLite. A backup newer than the app's schema is refused (`newer_version`). It can only contain month and year. |
| Billie Command | No | `packages/billie-commands/schema/platforms.json` lists no `budget.*` operation for the desktop. `desktopController.ts` answers "works on the website". |
| Billie budget drafts (`services/budgetDrafts.ts`) | No | A website-ledger backend only. The desktop Plan with Billie panel gets no draft workspace. |
| Deleting a downloaded project | Deletes device budgets on that project | `webSync.ts:240`. Not a period issue (device rows are month and year). |

If something did try to write another kind into the device `budgets` table, the table rejects it:
`budgets.period TEXT NOT NULL CHECK (period IN ('month','year'))` (migration `0007_ledger.sql`). The statement
fails, and `webSync` runs its batches through `sql.transaction`, so a failing statement would roll the batch back
(rejection, not partial data and not a crash). No code path does this today.

## 3. Gap table

"Intended?" is judged against what the repository already says. Rows 1 to 4 are documented decisions. Rows 5 to 7
are incomplete or latent.

| # | Platform | Supported periods | Behaviour on an unsupported period | Intended? |
| --- | --- | --- | --- | --- |
| 1 | Web (Rails, `/app/budgets`, Billie Command, Postgres) | all 9 after the migration (today: month, year) | Before the migration the model refuses the 7 new kinds with `period_kind_unavailable`. After a rollback it refuses them again (`storable_periods` reads the live constraint). | Yes. Budget spec §7. |
| 2 | macOS (Tauri) | month, year | `saveBudget` throws `invalid_budget`; the SQLite CHECK refuses any other value. Nothing arrives from the website. | Yes. Documented in `BUDGET_PLATFORM_PARITY.md`, migrations `0036` and `0037` ("device budgets simply don't offer those features today") and the `budget_period_kinds_comment` in `financial-schema.json`. |
| 3 | Windows (Tauri) | month, year | Identical to macOS. `src-tauri/build.rs` embeds the same `migrations/*.sql` on every OS, and the TypeScript, the `ledger.ts` store and sqlx are shared. No budget code branches on `target_os` (the only `cfg(target_os)` hits are `cloud_api.rs` developer-AI). Never built or released (`clients/universal/README.md`). | Yes (same decision). Build status is separate. |
| 4 | Linux (Tauri) | month, year | Same shared code. `tauri.conf.json` has `"targets": "all"`, but the README lists no Linux build. Nothing OS-specific in budgets. | Yes (same decision). |
| 5 | iOS and Android (Tauri mobile, `clients/universal` only; no other client exists under `clients/`) | month, year | Same SQLite and code. Neither `src-tauri/gen/apple` nor `gen/android` exists. README: "Never compiled". The server accepts these platforms in `Finance::LocalDevice::PLATFORMS`, but they hold no budget data. | Yes (same decision), unverified at runtime. |
| 6 | Web draft workspace (`BudgetDraftWorkspace.tsx`, mounted from `web/budgets.tsx`) | picker offers month, year | **Incomplete, only after the relaxation lands.** `Finance::BudgetDrafts` validates against `BUDGET_PERIODS`, which widens with the JSON. A proposal for `weekly` loads, the `<select>` has no matching option and shows "Monthly", while the plan still says `weekly`. The person sees one thing and confirms another. | No. Fixed in the change set (see section 4). |
| 7 | Shared `periodBounds(on, period, monthStart)` in `packages/finance-core/src/ledger/domain.ts` | month, year | **Closed in `4e05a52b`: it now throws `RangeError` for any other kind; `Ledger.budgets()` omits such a row and `loadBudgetActuals` refuses it (tests in `ledger.test.ts` and `budgetPeriodFailClosed.test.ts`). Before that it was latent:** Any other string silently falls through to the month calculation. Unreachable today (the CHECK stops such a row). It would turn a future wrong write into a quietly wrong spending window instead of an error. | No, but not worth a change now: the Rails parity fixtures and the 9-kind engine (`budget/periods.ts`) already cover the real windows. Revisit with the SQLite migration (section 5). |

What differs per OS: nothing in budgets. The differences are build and signing status, the WebView
(WKWebView, WebView2, WebKitGTK) and macOS-only developer-AI features. The data layer is the same code and the
same migration files on every OS.

## 4. Code change (inside the change set, not landed)

Rows 2 to 5 need no code. Row 6 is a small, isolated fix with tests. It touches the committed
`public/budgets.js` bundle, so it belongs in the same landing as the relaxation (the bundles are rebuilt there
anyway) and not on `main` today.

- `clients/universal/src/components/BudgetDraftWorkspace.tsx`: when the draft's period is not month or year, render
  it as an extra, selected option (underscores shown as spaces) instead of letting the select display "Monthly".
  No new strings, no type change, no behaviour change for month and year.
- `clients/universal/test/budgetDrafts.test.tsx`: two tests. A weekly proposal keeps `weekly` selected with
  options `month, year, weekly`; a new draft offers only `month, year`. The first test fails without the fix
  (checked by reverting the component).
- `clients/universal/test/budgetPeriodBoundary.test.ts` (new, 3 tests): the 7 other kinds listed in
  `financial-schema.json` are exactly the unsupported set; `saveBudget` refuses each with `invalid_budget` and
  writes no row; the `budgets` table rejects each with a CHECK error even through raw SQL.

Results (clean `git archive` of `c022ecd2` plus the patch, `clients/universal`):
`vitest run test/budgetDrafts.test.tsx` 11 passed; `tsc --noEmit` clean; the review's Vitest set (finance-core tests,
`test/budget*`, `committedBundlesLoad`, `personalTemplatesPlan`, `ledger*`) 48 files, 912 tests, all pass (the review
baseline was 47 files, 907 tests; +2 draft tests, +3 boundary tests). No Rust file changed, so no
cargo run was needed. No SQLite migration is involved.

## 5. Design only: widening the device book (needs a ledger schema migration)

Not implemented. Needs an owner decision and a migration on real user ledgers.

1. **Why a rebuild.** SQLite cannot alter a CHECK. Migration `0038` would create `budgets_new` with
   `CHECK (period IN (<the 9 kinds>))`, copy rows, drop and rename, then recreate `index_budgets_on_scope` and the
   `history_budgets_*` triggers (same pattern as `0036` and `0037`) and empty the budgets undo history. It must
   preserve `id` (children `budget_plans.budget_id` and `ON DELETE CASCADE` depend on it). `PRAGMA foreign_keys` has to
   be handled inside the migration runner's transaction rules.
2. **Index.** Combine with `migrations/sqlite_next_budget_live_scope.sql` (live-scope partial index), so a
   weekly and a monthly budget in one scope coexist as on the server.
3. **Windows.** Replace the month and year branch of `periodBounds` for device budgets with the 9-kind
   `packages/finance-core/src/budget/periods.ts` windows (which carry week start, custom range and goal logic), and
   store `period_config`, `starts_on`, `ends_on` (not on the device today; `0037` says they are Web-only). Without
   those columns `custom_range`, `one_time` and `until_goal_reached` cannot be represented, so a first step could
   widen to `daily weekly biweekly quarter` only.
4. **Sync.** There is no budget endpoint. Syncing would need a new read-only `client_api` budget list, a conflict
   rule (the two ledgers are independent books today), and a decision about whether device budgets stay local.
   Parity fixtures (`budget-platform-parity.json`) would need the new kinds on both sides.
5. **Compatibility.** Bump `LOCAL_SCHEMA_VERSION`. Older apps refuse newer backups (`newer_version`), which is the
   desired failure. The Stable app is on 0.9.0 and the Dev app is on a later migration set, so a device migration
   is a coordinated release, not a hotfix.
6. **Tests.** A Vitest migration test over a populated `0037` database (rows identical after, history empty), the
   cargo migration suite, and a backup round trip with a weekly budget.

Recommendation: keep the device book at month and year until a product decision says devices need weekly or
quarterly budgets. The user-visible gap today is only that the desktop shows no hint that the website holds other
period kinds (the "Edit website budgets" link is the only bridge).
