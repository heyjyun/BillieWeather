# Confirmed defects

Generated 2026-12-09 by the documentation agent from `FINDINGS-REGISTER.json`, `raw/V1-verification.json`, `raw/V2-verification.json`, `raw/V3-verification.json`, `raw/R5a-remediation.json`, `raw/R5b-remediation.json`, `MIGRATION-COORDINATION.md`, `OWNER-DECISIONS.md` and `CAMPAIGN-STATE.json`. Nothing here was re-tested by the documentation agent.

## Inclusion rule and overrides

An item is listed only if one of these holds: a verifier (V1, V2, V3) returned CONFIRMED or PARTIAL; the Director verified it; or the raw finding or an R5 remediation file records an executed reproduction (the column "evidence source" says which). Pure static findings with no verification are in `MODERATE-ISSUES-BACKLOG.md`.

- Verification supersedes the original severity and complexity. V1 and V3 gave both values. V2 gave only a verdict and an `l1_fix` flag, so severity stays as registered, and complexity is L1 when V2 said an L1 fix exists, otherwise at least L2 (V2 D2, D4, D10).
- Director overrides: A17-01 (PWA-182) is an L2 info item, since the inline adapter is intentional and line 98 is dead. A04a-02 (PWA-023) is not used by the Production migration (grep).
- PARTIAL PWA-036, PWA-098, PWA-100 (C6, C7, C8) are low severity.
- Refuted, so not defects: PWA-154 (A19-01, D1: the `has_many :feedback_reports, dependent: :destroy` is declared in `config/initializers/feedback.rb`, so attachments are purged), PWA-058 (A05-02, D6: the documented token scope is create and read receipts; only an optional hardening remains).
- No finding was confirmed at critical severity. No Production data was touched by any verification.

## Counts

| Severity | L1 | L2 | L3 | L4 | Total |
| --- | --- | --- | --- | --- | --- |
| critical | 0 | 0 | 0 | 0 | 0 |
| high | 1 | 1 | 1 | 1 | 4 |
| medium | 6 | 9 | 3 | 0 | 18 |
| low | 5 | 6 | 0 | 0 | 11 |
| info | 1 | 1 | 0 | 0 | 2 |
| **Total** | 13 | 17 | 4 | 1 | 35 |

## High (4)

| PWA id | Local id | File:line | Domain | Title | Verdict and evidence source | Cx | Status | Owner campaign |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| PWA-011 | A03-A15-01 | config/environments/production.rb:170 | A15 | Production inline Active Job + retry_on(wait:) raises NotImplementedError (not StandardError) out of... | Director-verified (activejob 8.1.4.1 source) + executed standalone mocked-job script recorded in raw/A03-A15.json | L4 | backlog, held: no commit to journal_source.rb until the migration window closes | none |
| PWA-097 | A09-A10-01 | app/services/finance/receipt_fields.rb:33 | A09 | Typed/confirmed receipt amounts strip commas, so a comma-decimal '12,50' is stored as 1250.00 | CONFIRMED (V2 D7, ruby check of BigDecimal) + Director code read; R5a F1 test failed 6 before the fix | L1 | fixed (081aab7d), R5 F1 (R5a) | OCR |
| PWA-165 | A16-01 | ops/local-production/backup/backup.py | A16 | No automated offsite copy of the daily backups; the Mac holds the live database and every local backup | Director-verified (grep: no upload code under ops/local-production); migration lead confirmed 2026-12-09 ~18:35 | L2 | handed to migration (accepted; offsite upload LaunchAgent in progress) | Local-first migration (claude-582ff47d); Fable candidate |
| PWA-191 | R3a-01 | clients/universal/src/services/ledger.ts:2061 | A04 | Device sync poison pill: a local refund linked to a web copy makes every later download abort when the... | CONFIRMED (V3 E1, high L3; static + sql.js batch rollback) + trigger-level SQLite reproduction executed in raw/R3a.json | L3 | backlog; Fable candidate (sync) | Fable candidate |

## Medium (18)

| PWA id | Local id | File:line | Domain | Title | Verdict and evidence source | Cx | Status | Owner campaign |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| PWA-013 | A03-A15-03 | db/schema.rb:3269 | A03 | Composite ON DELETE SET NULL foreign keys null user_id (NOT NULL): deleting a matched transaction fails | Executed generic proof in raw/A03-A15.json (TEMP table inside BEGIN..ROLLBACK on local :5432); app-level repro not run | L2 | backlog | Task 01 (claude-eeacfe1b) |
| PWA-022 | A04a-01 | app/services/finance/fx/portfolio.rb:31-43 | A04 | Net worth / available funds (Fx::Portfolio) ignore currency-subledger postings: raw pocket only, no tail,... | CONFIRMED (V1 C1, opus scratch Rails test; 210 vs 200 USD) + executed scratch test in raw/A04a.json (520 CNY / 3.97 percent overstatement) | L3 | backlog | none |
| PWA-023 | A04a-02 | app/services/official_account_sync/catalog.rb:25-26 | A04 | Admin account transfer (OfficialAccountSync) drops the multi-currency lifecycle: settled_into rows revive,... | CONFIRMED (V1 C2, scratch test: live count 2 to 3, sum -70 to -120); Director grep: not used by migration | L2 | owner decision OD-A2 (default: note only; do not run the sync) | none |
| PWA-046 | A04c-01 | app/services/finance/cash_flow_forecast.rb:363-372 | A04 | Cash-flow forecast deducts every past unposted recurring occurrence again (forecast_only /... | CONFIRMED (V1 C3, scratch test) + executed probe in raw/A04c.json (day0 -2000, last -3000) | L2 | backlog | FIE V2 (claude-b7d5a10d) |
| PWA-047 | A04c-02 | app/services/finance/cash_flow_forecast.rb:46-48 | A04 | Canonical forecast double-counts receivable income: baseline income average includes past invoice payments... | CONFIRMED (V1 C4, static verification against ForecastLayer contract) | L2 | backlog | FIE V2 (claude-b7d5a10d) |
| PWA-048 | A04c-03 | app/models/finance/budget.rb:180-193 | A04 | Budget rollover policy carry is applied by notifications but ignored by the budget status shown on the page,... | CONFIRMED (V1 C5, scratch test: status over/-50 vs available 600) | L2 | backlog | none |
| PWA-057 | A05-01 | app/controllers/sessions_controller.rb:1 | A05 | Web sign-in and password-reset endpoints have no application rate limit; | PARTIAL (V2 D5: confirmed no rate limit and no paranoid mode; Devise lockable caps guessing at 20 tries per hour per account) | L1 | backlog | Local-first migration (claude-582ff47d) |
| PWA-067 | A06-01 | clients/universal/src/pages/Insights.tsx:87 | A06 | AI Insight card actions (dismiss/later/rate/withdraw) fail silently when the API call rejects | CONFIRMED (V2 D9, static) | L1 | fixed (081aab7d), R5 C2 (R5b) | none |
| PWA-086 | A08-01 | app/services/ai/gateway.rb:23 | A08 | Whole-request privacy refusal is triggered by BillieWeather's own tool output; | CONFIRMED (V2 D3, static) + R5a F2 test (digest flagged sensitive) failed before the fix | L1 | fixed (081aab7d), R5 F2 (R5a) | none |
| PWA-087 | A08-02 | app/services/finance/ask_billie_global.rb:85-87,124-153 | A08 | Ask Billie request_id idempotency fails on client disconnect and on concurrent retries, causing re-billing... | CONFIRMED (V2 D4, static; disconnect part small, concurrency part needs a lock) | L2 | backlog | none |
| PWA-088 | A08-03 | app/services/ai/grounding.rb:25-33,59-69,79-92,104-127 | A08 | Ai::Grounding (main) accepts invented figures: unit multipliers are ignored, date parts become arithmetic... | Executed standalone script recorded in raw/A08.json (synthetic evidence; no Rails, DB or AI call) | L3 | backlog | FIE V2 (claude-b7d5a10d) |
| PWA-114 | A11-03 | test/integration/budget_security_test.rb:258 | A11 | Several tests self-skip while a known defect is open, so the suite stays green with the defect present | PARTIAL (V1 C9: skip no longer fires, but the real Web form still double-moves; test run 26/26 pass) + R5a F7 test failed 2 before the fix | L1 | partly fixed (081aab7d) (S2 via F7); remaining skips in backlog | other lane (command_tools.rb) |
| PWA-141 | A13-01 | config/locales/financing_links.ja.yml:17 | A13 | Plural hashes with only :other raise I18n::InvalidPluralizationData when count is 1 (ja, ko, zh-CN, zh-TW) | Executed R5a F5 scan: 18 other-only plural hashes before the fix (raw/R5a-remediation.json) | L1 | fixed (081aab7d), R5 F5 (R5a) | none |
| PWA-144 | A13-04 | packages/finance-core/src/money.ts:29-36 | A13 | finance-core formatMoney ignores locale and currency minor units (used by 13 client files) | Executed verbatim copy of formatMoney under node, recorded in raw/A13.json; UI not run | L2 | backlog | none |
| PWA-156 | A14-01 | app/controllers/client_api/v1/receivable_invoices_controller.rb:21 | A14 | Receivable payment endpoint is not idempotent: retried POST records a duplicate partial payment | CONFIRMED (V2 D2, static; partial payments only; fix needs a migration) | L2 | backlog | Task 01 (claude-eeacfe1b) |
| PWA-193 | R3a-03 | clients/universal/src/services/store.ts:1709-1717 | A04 | Website deletion hard-deletes the device copy even when the person edited it, cascading device-only links,... | CONFIRMED (V3 E3, executed Vitest probe: 2 rows hard-deleted, links 0, tags 0, orphan leg left as unpaired transfer) | L3 | backlog | none |
| PWA-195 | R3a-05 | app/services/finance/receipt_reconciler.rb:316-335 | A04 | Receipt match supersedes a receipt entry that has a confirmed settlement without reversing it: the retired... | PARTIAL (V3 E2: mechanism confirmed by Rails probe with forced pending state; latent, no normal path creates a pending receipt entry) | L2 | backlog | none |
| PWA-196 | R3a-06 | clients/universal/src/services/cloudUpload.ts:44 | A04 | Local-to-cloud transfer: the server's 409 all_duplicates is reported as 'currency mismatch' and aborts the... | CONFIRMED (V3 E5, executed Vitest probe with mocked fetch) | L1 | backlog | none |

## Low (11)

| PWA id | Local id | File:line | Domain | Title | Verdict and evidence source | Cx | Status | Owner campaign |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| PWA-007 | A01A02-07 | app/services/finance/feedback_loops.rb:16 | A02 | Finance::FeedbackLoops has no callers | CONFIRMED (V2 D11, no call sites; dead for now, owner/BAIE decision needed) | L1 | backlog | FIE V2 (claude-b7d5a10d) |
| PWA-036 | A04b-02 | app/services/finance/fx/portfolio.rb:44 | A04 | Net-worth and point-in-time valuations accept a rate sheet of any age (no 7-day bound), unlike ledger... | PARTIAL (V1 C6: behavior reproduced with a 400-day-old sheet, but documented in multi-currency-ledger.md section 4; improvement-grade) | L2 | backlog | Task 01 (claude-eeacfe1b) |
| PWA-037 | A04b-03 | clients/universal/src/pages/BudgetsHome.tsx:135 | A04 | Budget notification dates render one day early west of UTC (date-only ISO string parsed as UTC midnight) | CONFIRMED (V2 D8) + executed node one-liner in raw/A04b.json (3/30/2026 for 2026-03-31 at TZ=America/Chicago) | L1 | fixed (081aab7d), R5 C1 (R5b) | none |
| PWA-090 | A08-05 | app/services/billie_command/system_two/interpreter.rb:34-36,55-57 | A08 | Failed System 2 commands lose their cost attribution: Ai::Error has no usage_event_ids, so the Interpreter's... | CONFIRMED (V2 D12, static) + R5a F3 test (NoMethodError usage_event_ids) failed before the fix | L1 | fixed (081aab7d), R5 F3 (R5a) | FIE V2 (claude-b7d5a10d) |
| PWA-098 | A09-A10-02 | app/services/finance/pdf_statement_extractor.rb:36 | A09 | PDF statement dates are always read as MM/DD/YYYY; DD/MM statements with day<=12 are silently swapped and can... | PARTIAL (V1 C7, static: silent only when every slash date has day <= 12; a documented month-first limitation) | L2 | backlog | OCR |
| PWA-100 | A09-A10-04 | app/models/finance/merchant_rule.rb:52 | A10 | MerchantRule.line_only? classifies without the account type, so credit-card payment lines are not treated as... | PARTIAL (V1 C8, scratch test: reproduces only for a negative PAYMENT THANK YOU line or another account type) | L2 | backlog | NLP V2 |
| PWA-124 | A12-01 | package.json:8 | A12 | Direct root npm dependency @esbuild-plugins/node-globals-polyfill is never referenced | PARTIAL (V2 D10: zero references found; removal needs a lockfile regeneration and the Bullet Train theme may need them) | L2 | backlog | none |
| PWA-125 | A12-02 | package.json:29 | A12 | Direct root npm dependency postcss-nested is unused by the PostCSS pipeline | PARTIAL (V2 D10, same as PWA-124) | L2 | backlog | none |
| PWA-126 | A12-03 | package.json:13 | A12 | Direct root npm dependency @neon/env is unused; only @neon/config is imported | PARTIAL (V2 D10, same as PWA-124) | L2 | backlog | none |
| PWA-205 | R3b-01 | clients/universal/src/reports/Library.tsx:84 | A06 | Reports Library: late AI-generated definition overwrites outcome of a newer query | Executed R5b C4 test: with the sequence guard removed the stale-result test fails (raw/R5b-remediation.json) | L1 | fixed (081aab7d), R5 C4 (R5b) | none |
| PWA-209 | R3b-05 | app/services/tax/workpaper.rb:56 | A06 | Tax workpaper CSV neutralisation is weaker than the transaction/report CSV exporters | Executed R5a F4 test failed for whitespace and full-width prefixes before the fix (raw/R5a-remediation.json) | L1 | fixed (081aab7d), R5 F4 (R5a) | none |

## Info (2)

| PWA id | Local id | File:line | Domain | Title | Verdict and evidence source | Cx | Status | Owner campaign |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| PWA-182 | A17-01 | config/environments/production.rb:98 | A17 | Production ActiveJob adapter is set to :sidekiq and then overridden to :inline in the same file | Director-verified and downgraded to L2 info: inline adapter is intentional; line 98 is dead and misleading | L2 | handed to migration (owner campaign decides) | Local-first migration (claude-582ff47d) |
| PWA-186 | A17-05 | packages/finance-core/src/categories.ts:12 | A17 | CUSTOM_CATEGORY_MAX is a @deprecated alias with no remaining references | CONFIRMED (V2 D11, git grep returns the definition only) | L1 | backlog (R5 F6 skipped per owner call) | none |

## Refuted or withdrawn after verification

| PWA id | Local id | Title | Verdict | Note |
| --- | --- | --- | --- | --- |
| PWA-154 | A19-01 | Account deletion leaves feedback-report screenshots/attachments (and blobs) orphaned; | REFUTED (V2 D1) | Deletion path purges attachments and writes tombstones. Optional hardening: a regression test (none found) and moving the `has_many` into `app/models/user.rb`. |
| PWA-058 | A05-02 | Receipt-only Shortcut capture token can read every receipt of its owner, including matched bank... | REFUTED (V2 D6) | Code matches the documented scope. Optional small hardening: drop the matched `transaction` block from `receipt_json` for Shortcut tokens (`receipts_controller.rb:104-119`). |
| PWA-182 (original L4 claim) | A17-01 | Production queue adapter set twice | Downgraded by the Director | Listed above as info L2. |

## R5 fixes without independent verification

Applied uncommitted in the working tree (see `TEST-AND-VERIFICATION-REPORT.md` for the commands that were run). These were not in a V1/V2/V3 scope:

| PWA id | Local id | R5 item | Note |
| --- | --- | --- | --- |
| PWA-069 | A06-03 | C3 (R5b) | Donut legends made keyboard-focusable buttons; covered by `clients/universal/test/r5bUiFixes.test.tsx`. Original defect was static only. |

## Environment finding from verification

PWA-ENV-01 (A20, low, L1 candidate, from `TEST-AND-VERIFICATION-REPORT.md`): `mise.toml` pins only Ruby, so the default `node` here is 26.13.1 and 3 Vitest suites (17 tests) fail at setup because Node 26 `localStorage` shadows jsdom. Under Node 24.15.0 (`.nvmrc`) they pass. It has no PWA register id yet. Shared tooling, so it needs an owner/infra decision.
