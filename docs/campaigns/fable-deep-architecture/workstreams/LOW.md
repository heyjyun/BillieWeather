# LOW: low-severity audit findings no workstream owns

## Codex checkpoint

CX-B19 passed the TypeScript check and all 51 tests in the seven named Vitest files on an export of `a6f6ab5e` with the ten attributed plural-message paths. The data-page suite printed React act warnings. The remaining count strings identified below are follow-up work.

## Codex independent verification · CX-A17 dependencies, 2026-12-10

- **PWA-128:** the root Yarn lock has 21 package names resolved across multiple major versions. `corepack yarn dedupe --strategy highest --check` reports only one compatible dedupe, a patch-level `tinyglobby` change from 0.2.15 to 0.2.17. The other multi-major ranges cannot share a version under their declared constraints. The root `yarn.lock` and resolutions were left unchanged. `corepack yarn install --immutable --mode=skip-build` passed in an isolated export of `ee0cb033`.
- **PWA-138:** `zapier-platform-core` and `mocha` are pinned to the versions already resolved by `zapier/yarn.lock` (18.5.1 and 11.7.5); `should` was already bounded. Regenerating the lock changed only selectors: all 158 `(resolution, version)` pairs stayed identical. An isolated install, immutable reinstall and offline tests passed (`corepack yarn test`, 4 tests).
- The pinned platform core is v18, whose `z.request()` rejects the old interpolated URL strings. Create and subscribe request functions now build those URLs with JavaScript interpolation. Zapier tests use local request stubs and webhook samples, so they make no API calls. The v18 test run before this adjustment failed all four old scaffold tests; after the adjustment all four passed.


## Claude checkpoint (claude-b2962c5e-low, claude-sonnet-5-5, 2026-12-10 ~14:20 CST)

- Done and committed: PWA-005 (03f9ba9e, VL2-1 fix 384746db), PWA-070/149/150 (5e72e57b). Tax tests in clean export: 59 tests, 0 failures (finance_tax_department, client_api_tax, finance_feature_library).
- PWA-148 (plural mechanism) is UNVERIFIED WIP, left uncommitted in the tree (not in a clean export run yet): `clients/universal/src/i18n/index.tsx` (ICU-style `{count, plural, one {# x} other {# xs}}` in `interpolate(text, vars, locale)`, `t` passes locale), `en.ts` and `es.ts` (counted strings migrated; zh-CN, zh-TW, ja, ko need no change, `other` is the only form and plain `{count}` works), `settings/AccountTagsSection.tsx`, `AccountCategoriesSection.tsx`, `FinancialInstitutionsSection.tsx` (pass locale), `test/i18n.test.ts` (placeholder helper understands plurals), `test/syncStatus.test.tsx`, `test/categoriesPage.test.tsx` (updated expectations), new `test/pluralMessages.test.ts`.
- Tests: pluralMessages (4) and i18n (9) pass in the working tree; pluralMessages failed before the code. In a clean-export overlay, 90 of 95 passed; the 5 failures were old string expectations in syncStatus and categoriesPage, since fixed in the tree but not re-run.
- Next step: run `npx vitest run test/pluralMessages.test.ts test/i18n.test.ts test/syncStatus.test.tsx test/categoriesPage.test.tsx test/financialDataHub.test.tsx test/dataPage.test.tsx test/historyControls.test.tsx` and `npx tsc --noEmit` in a `git archive HEAD` export plus this overlay (Node 24, via test-slot), then commit those paths. Remaining "(s)" strings in other tables (accounts/pageMessages.ts, commands/handlers.ts) are not migrated.


Label `claude-b2962c5e-low`, model `claude-sonnet-5-5` (Sonnet 5.5), test tag `fdlow`. Status: DONE (pre-Fable phase).

## Findings
| Finding | Result |
| --- | --- |
| PWA-005 | Added `Finance::IsoDate.parse` (rescues Date::Error/TypeError only) and replaced the 7 inline `begin/rescue` blocks in tax_overview, categories, budgets controllers and `Finance::Domain`. The 9 `parse_date` helpers were NOT merged: they differ (`:bad` sentinel, raise InvalidPeriod, year range, strict regex), so consolidation is not behaviour-identical. |
| PWA-070 | Transactions (suspects, unposted, trash) and Accounts (subledgers, evidence) reads now have a stale-response guard and clear their result on failure. Import/FinancialDataHub/Manual already had guards. |
| PWA-148 | Not done: touching `interpolate()` and migrating 70+ strings needs the claimed i18n files (WS04 holds all six locale tables). Design: `t(key,{count})` using `Intl.PluralRules`, looking up `<key>.one|other`. Left for after the i18n claims clear. |
| PWA-149 | Recurring page aria-labels localized (new `a11y` group, six locales). The AI settings screens are Mac-Dev-only English by design; LearningControlCenter/AboutSection not done (en/es/ja/ko/zh tables claimed by WS04). |
| PWA-150 | Client: shared `services/searchFold.ts` (NFKC + toLocaleLowerCase) used by Transactions, BudgetsHome personal templates and account search. Server ILIKE and SQLite LIKE escaping not changed (schema or larger work). |
| PWA-145 | Owner decision OD-A6 (Rails number helpers locale-blind). Skipped. |
| PWA-187, PWA-007, PWA-186, PWA-124-126 | Owner decisions OD-A4/OD-A5 (dead code, unused dependencies). Nothing deleted. |

## VL2-1 follow-up

`Finance::IsoDate.parse` now rescues `ArgumentError, TypeError` (Date::Error is a subclass; `Date.iso8601` raises a plain ArgumentError for input over 128 characters), so over-long date params fall back as before instead of a 500. Regression tests in `test/services/finance/iso_date_test.rb` (unit, `Finance::Domain.entry_problems`, budgets `?on=` and categories date range): 3 errors on clean HEAD export, 0 after the fix. Clean `git archive HEAD` export plus overlay (tag fdlow, via test-slot): iso_date, categories_controller, finance_budgets_controller, finance_tax_department: 44 tests, 0 failures.
