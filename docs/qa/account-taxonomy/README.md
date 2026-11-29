# Account taxonomy: acceptance record

2026-11-28. Developed directly on `main`, with synthetic data only.

## The taxonomy

| Group | Types |
| --- | --- |
| Liquid assets | Checking accounts · Savings accounts · Cash · Digital wallets · Term deposits |
| Financial assets | Investment accounts · Receivables and debt claims · Retirement accounts |
| Liabilities | Credit cards · Mortgages · Auto loans · Personal loans · Other liabilities |
| Other | Other assets · Custom accounts |

Fixed assets stay in their own module.

## How it is stored (backward compatible)

The nine base types (`account_type`) are unchanged. Six refined types are stored in a new nullable
`account_subtype` column beside the base type:

| Subtype | Base type |
| --- | --- |
| `term_deposit` | `savings` |
| `retirement` | `investment` |
| `mortgage`, `auto_loan`, `personal_loan` | `loan` |
| `custom` | `other` |

The base types `payment_app`, `loan` and `other` are shown as Digital wallets, Other liabilities and
Other assets.

The table above lists category names. Each account's type label is singular ("Checking account",
"Mortgage", "Digital wallet"), because it names one account and seeds AI capture's suggested names.

- **No reclassification.** Existing accounts keep `account_subtype = NULL` and their exact meaning.
  Older app versions and sync peers still see a valid `account_type`.
- **Additive migrations only:** Rails `20261128002000_add_finance_account_subtype` and SQLite
  `0013_account_subtypes`. There is no table rebuild. Both databases reject a subtype that does not
  belong to its base type with a CHECK constraint.
- **A base type never changes class, group or statement identity.** Liability sign, net worth,
  liquid assets, transfer rules and statement matching (`cash` / `credit` identity) behave exactly as
  before. Refined types inherit them from the base type.
- **Manual classifications are preserved.** Writers that pass a base type (statement imports, older
  callers) keep a subtype that still fits. Only an explicit choice in the grouped type selector
  changes it.
- **Shared source:** `packages/finance-core/schema/financial-schema.json` (`account_subtypes`,
  `account_groups`) feeds Rails (`Finance::Domain`) and both clients (`@billie/finance-core`). Labels
  exist in six languages in `billie.ledger.account_types` / `account_groups` and in the client
  ledger messages.

## Where it applies

- **Account forms on both platforms:** a grouped selector by Liquid / Financial / Liabilities / Other.
- **Accounts & Assets table on both platforms:** grouping, subgroup per type, type column, search,
  filters, order.
- **AI account capture (`public/account-capture.mjs`):** recognizes term deposits, retirement accounts
  (401(k), IRA, pension, …), mortgages, auto loans and personal loans in six languages. The new loans
  are treated as debt. A subtype is not counted as a conflicting second type in screenshots.
- **Statement imports:** keep creating base-typed accounts with the unchanged identity contract. The
  owner refines the type afterwards.
- **Overview, reports and forecasts:** use the base type's class and group, so totals do not change
  when an account is refined.

## Before and after (Web, isolated synthetic preview)

| Scene | Image |
| --- | --- |
| Before: deployed `ff8ebd6`, synthetic book | [en](before-populated-1440.png) · [简体中文](before-populated-1440-zh-CN.png) |
| Compatibility: new code, same untouched records (labels only) | [en](compat-populated-1440.png) |
| After: refined types added (CD, 401(k), mortgage, personal loan, custom; "Car loan" refined to Auto loans) | [en](after-populated-1440.png) · [dark](after-populated-1440-dark.png) · [简体中文](after-populated-1440-zh-CN.png) · [phone 390 px](after-populated-390.png) |

The first after-capture showed term deposits and retirement accounts under "Other": the table's
grouping did not resolve subtypes to their base type. This was fixed in `overview/model.ts`
`group()` and is covered by `test/accountSubtypes.test.ts`.

## Reproduce

```sh
# before: from a snapshot of the earlier commit; after: from the current checkout
RAILS_ENV=test DATABASE_URL=postgres:///accounts_preview_test bin/rails db:create db:schema:load
RAILS_ENV=test DATABASE_URL=postgres:///accounts_preview_test ACCOUNTS_TEST_PASSWORD=… bin/rails runner docs/qa/accounts-redesign/seed.rb
RAILS_ENV=test DATABASE_URL=postgres:///accounts_preview_test bin/rails db:migrate        # after only
RAILS_ENV=test DATABASE_URL=postgres:///accounts_preview_test bin/rails runner docs/qa/account-taxonomy/seed-refined.rb
RAILS_ENV=test DATABASE_URL=postgres:///accounts_preview_test bin/rails server -b 127.0.0.1 -p 18481
ACCOUNTS_ORIGIN=http://127.0.0.1:18481 ACCOUNTS_TEST_PASSWORD=… CAPTURE_PREFIX=after node docs/qa/account-taxonomy/capture-web.mjs
```

Afterwards, drop `accounts_preview_test` and stop the servers.

## Development runtime acceptance (deployed `7f8003c`, Dev.app build 211)

Headless Chrome against the deployed Development Web (`http://localhost:3000`, Neon `development`),
signed in as a synthetic development user (`dev-acceptance-…@example.invalid`). Two synthetic accounts
were created through the grouped selector:

- [Accounts & Assets](devweb-runtime-accounts.png): the 6-month CD sits under Liquid assets and the
  mortgage under Liabilities. Total liabilities are $180,000, net worth is −$175,000, and liquid
  assets are $5,000.
- [New account form](devweb-runtime-new-account.png): the type selector grouped as Liquid assets /
  Financial assets / Liabilities / Other, with all 15 types.

The timing badge in the corner is the development-only profiler. Native Dev.app GUI acceptance was not
run, because opening the app would take the foreground from the owner. The installed bundle was verified
instead: identifier `com.billieweather.client.dev`, build 211, embedded commit `7f8003c…`, localhost
servers only, and a valid signature.
