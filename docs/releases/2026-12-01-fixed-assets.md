# Release item: Feature Management redesign + Fixed Assets

Prepared by Claude Code session `claude-9c28c228` on 2026-12-01. There is no Commander role any more (owner,
2026-12-01): the owner's explicit instruction to ship this work authorizes its Production migration and deploy
(CLAUDE.md, "Production operations"). `BILLIE_RELEASE_APPROVAL` is an audit label only. Only one release runs at a
time: wait for any release another session has announced to finish.

## Status

| Step | State |
| --- | --- |
| Implemented on `main` | yes (see the commit that adds this file) |
| Tests (local, disposable DB, export of `main` + this work) | see the commit message and the session report |
| Development (`ops/dev-update.sh`) | applied on commit (additive migration, Neon `development` only) |
| Production migration | `20261201120000_create_finance_fixed_assets`, additive; run by the release (see below) |
| Production deploy | the next release that contains this commit; state recorded in the session report |
| Stable app | not built or changed; the app only adds an "Open on the website" entry for Fixed Assets |

## What ships

- Settings › Features & Sidebar: compact Feature Management rows (64 px, with visible descriptions, Open, a shown/hidden state and the switch), availability kept separate from sidebar visibility, and no placeholder labels.
- Fixed Assets module (`/app/fixed-assets`): see [docs/architecture/fixed-assets.md](../architecture/fixed-assets.md).
- Integrations: Financial Overview, Accounts & Assets, Reports (non-cash section), Cash-flow Forecast (unscheduled items), Recurring & Bills (source asset), AI Insight (observations), Delete my financial data.
- Translations: all six languages (`config/locales/fixed_assets.*.yml`, `billie_modules.*.yml`), checked by `test/i18n/locale_completeness_test.rb`.

## Migration review (`20261201120000_create_finance_fixed_assets`)

- Additive only: six new tables, no change to an existing table, column or row. `change` is reversible.
- Owner-scoped composite foreign keys (`[id, user_id]`) to `users`, `finance_bank_accounts`, `finance_transactions` and `finance_recurring_rules`. Existing rows are never touched.
- Rehearsed on a disposable local database: migrate → rollback → migrate. After the rollback the rest of the schema is unchanged.
- `db/schema.rb` (owner-authorized while `codex-account-sync` held the claim): the commit carries the six tables, their 15 foreign keys and version `2026_12_01_120000` and nothing else of anyone's uncommitted work. It is the PostgreSQL 18 fixed point of `bin/db_schema_check`: loading it and dumping it again gives the same file, byte for byte. The same normalization also rewrites one already-committed constraint, `users_ask_billie_financial_access_allowed`, into its stable form. That constraint's meaning and columns are unchanged.

## Production steps

1. `ops/release.sh preflight|backup|rehearse $REL` for the final REL. Both the restore point and the rehearsal must pass.
2. Migrate: `ops/release.sh migrate $REL`. `BILLIE_RELEASE_APPROVAL` is optional and defaults to `auto-<commit>`.
3. Deploy REL, then run the acceptance checks: `/up` returns 200; `/app/settings/features` lists Fixed Assets with an Open link and a switch; `/app/fixed-assets` returns 200 for a signed-in account; no existing record changes (row counts for every existing finance table are the same before and after).
4. Rollback: there is no data to migrate back. Redeploy the previous revision, then roll back the migration (it only drops the six new tables), or restore from the runbook's Neon restore point.

No feature flag is needed. The module is off the sidebar by default (`default_sidebar_visible: false`), so existing sidebars and orders stay exactly as they were.
