# LOW: low-severity audit findings no workstream owns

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
