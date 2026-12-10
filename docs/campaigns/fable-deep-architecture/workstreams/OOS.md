# OOS: audit findings marked "out of campaign scope"

## Codex 恢复验证，2026-12-10

CX-A11 修正货币格式化后的负零。测试覆盖负零、四舍五入到零的日元和按整数显示的美元，保留达到半个日元时的负号。 两项回归在基线各失败一次。修复后共 14 个测试文件、295 项通过，TypeScript 检查通过。

## Codex checkpoint

VL2-13 was reproduced on Ruby 4.0.10 with both ambiguous monthly rows and a mixed-order footer. Rails repair e1073064 passed 149 tests. The TypeScript implementation uses the same transaction and period evidence as Rails, flags unresolved dates and conflicting reference dates for review, and checks balance reconciliation. Independent integration verification passed 23 Rails tests (105 assertions), 72 Vitest cases in five suites and the TypeScript check. The translation table contains 68 messages in each of six locales.

Agent `claude-b2962c5e-oos`, model id `claude-opus-5-5` (Opus 5.5). Test tags `fdoosm` (working tree), `fdoosx`
(clean `git archive HEAD` export plus overlay), helper `fdoos`. Helpers: `-oos-a` (Sonnet, PWA-143), `-oos-b`
(Sonnet, PWA-144).

## Claude checkpoint (claude-b2962c5e-oos, claude-opus-5-5, 2026-12-10 ~14:45 CST)

Handed to Codex on owner decision. Committed and verified: 24bb221f, 71a20a51, eb961d41, 935a28af, 337583ab,
7aa3b8f2 (see Commits). The two change sets below are **uncommitted in the tree, claims released**:

1. TS PDF port (PWA-098 + PWA-105), state: parity verified, client fixtures NOT verified.
   Paths: `packages/finance-core/src/{pdf.ts,statementYear.ts,importer.ts}`, `packages/finance-core/test/pdf.test.ts`,
   `packages/finance-core/fixtures/generate_expected.rb`, `packages/finance-core/fixtures/pdf/` (8 new `.txt`,
   `errors.json`), `packages/finance-core/fixtures/expected/pdf/*.json` (regenerated from Rails at HEAD 64e5454f),
   `clients/universal/test/{pdfImport,region}.test.ts` (balances added to fixtures).
   Verified in a clean export: `pdf.test.ts` 30/30 (8 parity cases failed before the port), `tsc --noEmit` clean.
   Before the fixture edits, `pdfImport.test.ts` (7) and `region.test.ts` (1) failed because clear statements
   now need reconcilable balances; the edited versions were never run (the slot queue was still waiting).
   Next: run `npx vitest run test/pdfImport.test.ts test/region.test.ts ../../packages/finance-core/test/pdf.test.ts`
   in `clients/universal`; if green, commit all paths together. Then apply `patches/oos/pwa-098-105-client-messages.patch`
   (needs `clients/universal/test/i18n.test.ts`, held by `claude-b2962c5e-low`).
2. PWA-144 remaining callers (helper `-oos-c`), state: implemented, NOT verified by me.
   Paths: `clients/universal/src/components/{ImportPreview.tsx,ocr/ReconcileList.tsx}`,
   `clients/universal/src/pages/{Receipt,BudgetMethodPlan,BudgetPlanPanel,BudgetsHome,Accounts}.tsx`,
   `clients/universal/test/importPreview.test.tsx` (zh expectation now `-US$30.00`), `clients/universal/test/formatMoneyLocale.test.tsx` (new).
   The helper reported 17 files, 139 tests passing in the working tree. Failing-first was not captured.
   Next: in a clean export run `test/formatMoneyLocale.test.tsx` against HEAD components (should fail), then with the
   overlay, plus `tsc`; commit. Still open: `Transactions.tsx`, `Categories.tsx` (held by `-low`), `commands/handlers.ts`
   (needs a language getter on HostDeps).

## Status

DONE, 2026-12-10 14:30 CST. All claims released.

## Why each item was excluded, and who owns the files (step 1)

| Finding | Coordinator's reason | Owner at 2026-12-10 | Decision |
| --- | --- | --- | --- |
| PWA-098 PDF dates MM/DD only (high) | OCR/import campaign area | OCR H3-H10 closed 2026-12-08; OCR continuous / NLP-OCR Phase III ended session 1 with no claims (docs/progress/NLP_V2_PHASE3_CAMPAIGN.md); no claim on `pdf_statement_extractor.rb` here. Unpushed OCR work on the Production Mac cannot be ruled out (UNVERIFIED) | fix on `main` (small diff) |
| PWA-105 PDF completeness | same | same | fix |
| PWA-100 `line_only?` ignores account type | NLP V2 area (FT-10) | NLP Phase III ended; PCI-6..10 deferred behind Task 01; `merchant_rule.rb` unclaimed | fix (additive keyword) |
| PWA-143 quick entry es/ja/ko | product i18n | unowned | fix (helper `-oos-a`) |
| PWA-144 `formatMoney` locale/minor units | Task 01 currency-precision plan | Task 01 agents all finished (docs/campaigns/task-01/AGENT-OWNERSHIP.md); `money.ts` only listed read-only (F13) | fix (helper `-oos-b`) |
| PWA-157 client API error envelopes | API-wide improvement | `receivable_*` controllers: WS07 (dirty); `ai_controller`: WS09 area | fix the unowned leak; patch for the rest |
| PWA-002 seven converters | Task 01 owns `fx/ledger_values.rb`; `accounting/poster.rb` WS02 | as stated | no unification; characterize + fix the outright bug in the receivables converters |

## Scope and findings reconciled

See "Commits" for shas.

- **PWA-098 confirmed, fixed.** `PdfStatementExtractor#parse_date` read every slash date month-first. Now the order
  is inferred per statement (`detect_date_order`): (1) a day above 12 in either position, from row dates and any
  full `dd/dd/yyyy` date (the statement period counts); (2) if none, the spread of the row dates read each way
  (circular day-of-year span; one reading must fit in 100 days and be at least 31 days narrower); (3) otherwise
  the currency hint (USD/CAD month-first, others day-first) is used only to fill the review form and the draft
  gets the actionable warning `pdf_date_order_assumed_*`, so it never auto-imports. Day-first and month-first proof
  in one file is refused (`pdf_date_order_conflict`). `StatementYearResolver` takes `order:` so a day-first period
  sets the year of short dates. Already-imported data is not touched.
- **PWA-105 confirmed (hypothesis reproduced), fixed.** Automatic import now needs the rows to reconcile with the
  statement's own opening (`beginning/opening/starting/previous balance`, `balance forward`) and ending
  (`ending/closing/new balance`) balance: `opening ± sum(rows) == ending` (± covers card statements that show what
  is owed). Mismatch: `pdf_rows_do_not_reconcile`; no balances: `pdf_not_reconciled`. Both are actionable, so the
  draft goes to review. Behaviour change: a PDF without balances is no longer auto-imported (it still opens for
  review). Tests that relied on auto-import of balance-less fixtures now carry balances.
- **PWA-100 confirmed, fixed.** At HEAD `MerchantRule.line_only?("AUTOPAY PAYMENT", 500)` is false while the same
  line read with `account_type: "credit_card"` (as `Categorizer#categorize` reads it) is `transaction` scope.
  `remember!`, `remember_batch!`, `preview` and `line_only?` take `account_type:`; `TransactionsController#update_notice`
  passes the transaction's account type.
- **PWA-143 confirmed, fixed** (helper `-oos-a`, Sonnet, reported `claude-sonnet-5-5`; reviewed here).
  `billie_quick_entry.yml` had only en/zh; es/ja/ko added. `QuickEntry` keyword lists gained gasto/gasté/pagué,
  ingreso/recibí/cobré, 収入 (Japanese), 지출/수입. New `test/i18n/multi_locale_files_test.rb` covers non-suffixed
  multi-locale files (failed at HEAD: "billie_quick_entry.yml has no ja section"); no other file has a gap.
- **PWA-144 confirmed, fixed** (helper `-oos-b`, Sonnet, reported `claude-sonnet-5-5`; reviewed here; I removed its
  explicit `vitest` import, which broke `tsc`). `formatMoney(cents, currency, locale = "en")` uses Intl with
  min(2, exponent) digits, cached, falling back to the old output; `formatMoneyWhole` for chart axes. Money,
  SpendingCharts, EntryForm, OrganizePanel pass the UI locale. ImportPreview stays en (its zh test pins `-$30.00`);
  handlers.ts, Receipt.tsx, BudgetPlanPanel, ReconcileList still use the en default (follow-up).
- **PWA-157 partly fixed.** `ClientApi::V1::AccountCategoriesController#move` returned the model's English
  ArgumentError text as the error code; now `{error: "invalid_move"}` (the client keys on status only,
  `cloudAccountClassification.ts`). The receivables controllers already return stable codes (`not_open`,
  `invalid_amount`, ...): not a defect. `ai_controller` (localized sentence as code) and `insight_cards_controller`
  (`RecordInvalid` sentence as code): ready patch `patches/oos/pwa-157-client-api-error-codes.patch`. A single
  `render_error` envelope across all controllers is not done (shipped apps parse today's bodies).
- **PWA-002 characterized; one outright bug fixed.** `Receivables::Currency#rate_for` and
  `Receivables::Analysis#conversion` derived the rate from the converted amount of one unit, which
  `Fx::Valuation` rounds to the target currency's minor unit: 1 JPY → 0.01 USD, so JPY receivables were overstated
  by ~50% (1000 JPY → 10.00 USD instead of 6.69). Both now use the exact `:rate`; `Receivables::Currency` rounds to
  the target's exponent instead of 2. Missing-rate behaviour pinned in `test/services/finance/fx/conversion_paths_test.rb`:
  receivables, fixed assets and `Fx::History` return nil (receivables also swallow and log any error);
  `Accounting::Poster` raises `MissingRate` (not exercised here: WS02 owns it and has WIP). Unification deferred:
  cross-subsystem trade-off (raise vs nil, staleness, rounding per caller) touching Task 01 and WS02 files.

## Commits

- 24bb221f PWA-098 + PWA-105 PDF date order and reconciliation
- 71a20a51 PWA-100 correction scope with account type
- eb961d41 PWA-002 exact rate in receivables converters, missing-rate characterization
- 935a28af PWA-143 quick entry es/ja/ko
- 337583ab PWA-157 account category move code; ready patch for ai/insight cards
- 7aa3b8f2 PWA-144 formatMoney locale and minor units

## Tests run

All in a clean `git archive a6306a4c` export plus this overlay, Ruby 4.0.10, `TEST_ENV_NUMBER=fdoosx`, one file per
process (the shared test slots stayed full for over 30 minutes; each file is small).

- Before the fix (HEAD code, new tests only): 12 of 33 failing (extractor 6, merchant rule 3 by missing keyword plus
  runner proof `line_only?("AUTOPAY PAYMENT", 500) => false` vs `transaction` with the card type, conversion 2,
  account categories 1). PWA-157 patch test fails on HEAD, passes with the patch.
- After: pdf_statement_extractor 22/0, merchant_rule_scope 3/0, conversion_paths 4/0, account_categories 4/0,
  statement_year_resolver 6/0, multi_locale_files 10/0, quick_entry 4/0, locale_completeness 59/0,
  batch_statement_import 3/0, balance_sync 21/0, pdf_inflate_guard 6/0, finance_account_balances 12/0,
  finance_workflow 21/0, finance_batch_upload 8/0, finance_localized_workflow 6/0, transactions_controller 3/0,
  personal_rule_batch 5/0, categorizer 10/0, nlp/integration 9/0, finance_manual_bookkeeping 10/0,
  receivables analysis 14/0, customer_profile 10/0, evaluation 9/0, analysis_batching 2/0, evaluation_batching 2/0,
  client_api_finance 21/0, categories_controller 13/0, billie_command/system_one 25/0, client_api_ai_turn_token 2/0.
- TypeScript (Node 24): `tsc --noEmit` clean; vitest money.test.ts 6/6, core.test.ts, importPreview, insightCard,
  r5bUiFixes and the 19 client UI files that assert money strings: 121/121.
- Not run: full Rails and client suites (verification lead); `statements_controller_test.rb` does not exist.
- Expectation changes (intended, PWA-105): five auto-import fixtures in four integration files and four in the
  extractor test now carry opening/closing balances.

## Follow-up 2 (lead request, 2026-12-10 ~14:20)

- **TypeScript PDF parser port (PWA-098 + PWA-105).** `pdf.ts` was free (WS03-a had committed). `inferSlashDateOrder`,
  `dateSpan`, `reconciliationWarning` mirror the Rails methods; `statementYear.ts` gained `englishPeriodReader(order)`;
  `importer.ts` gained `pdf_date_order_conflict`. Parity is enforced by the existing Ruby-generated fixtures:
  eight new `fixtures/pdf/*.txt` (a `.gbp.txt` suffix selects the currency, in `generate_expected.rb` and
  `pdf.test.ts`) plus a conflict case in `pdf/errors.json`; `expected/pdf/*.json` regenerated from Rails in a clean
  export (only the pdf files changed; `clean.json` now carries `pdf_not_reconciled`). Before the port 8 parity cases
  failed; after, all pass. Client fixtures in `pdfImport.test.ts` and `region.test.ts` got reconcilable balances.
- **Client messages: ready patch, not applied.** `patches/oos/pwa-098-105-client-messages.patch` adds the five codes
  to `clients/universal/scripts/sync-rails-translations.rb`, the regenerated `importErrors.json` and the count 62 → 67
  in `clients/universal/test/i18n.test.ts`, which `claude-b2962c5e-low` holds with WIP. Until applied, the client
  shows an empty line for these warnings; they still block automatic import.
- **PWA-144 remaining callers** (helper `-oos-c`, Sonnet, reported `claude-sonnet-5-5`): ImportPreview,
  ReconcileList, Receipt, BudgetMethodPlan, BudgetPlanPanel, BudgetsHome, Accounts pass the UI locale. Not changed:
  `pages/Transactions.tsx`, `pages/Categories.tsx` (claimed by `claude-b2962c5e-low`); `commands/handlers.ts`
  (HostDeps has no language getter; needs a small API addition). Callers that define their own local
  `formatMoney` (tax pages, Insights, InsightCard, reports model) already use Intl and are out of PWA-144.
  Expectation change: importPreview zh-CN/zh-TW now `-US$30.00` (Intl), en `-$30.00`.

## Needs from other workstreams / conflicts

- `claude-b2962c5e-low`: apply `patches/oos/pwa-098-105-client-messages.patch` (or the count change alone after
  running the sync script); pass the locale in `Transactions.tsx` and `Categories.tsx` formatMoney calls.
- WS09: apply `patches/oos/pwa-157-client-api-error-codes.patch` (ai_controller part) or reject it.
- Task 01 / Production Mac: if unpushed OCR or Task 01 work touches `pdf_statement_extractor.rb`,
  `statement_year_resolver.rb`, `merchant_rule.rb` or `receivables/currency.rb`, expect a small textual conflict.

## Owner decisions

None required. Reversible product choice made here: PDFs without reconcilable balances go to review instead of
auto-importing (PWA-105, audit's expected behaviour). To revert, drop the `pdf_not_reconciled` branch in
`reconciliation_warning`.

## Remaining risks and next steps

- Currency hint for ambiguous dates: CAD is treated month-first; Canadian issuers vary. Only affects the default
  shown for review.
- The completeness check does not read "Total credits/debits" lines; a statement with balances on one page and a
  dropped row is caught, one without balances goes to review.

CX-B18 的导入预览、西班牙语金额基线 1 项失败、英语 1 项通过。最终单独导出覆盖 13 个客户端文件，102 项通过，TypeScript 通过。交易筛选、类别汇总和命令执行时的语言也已接入。

### 本轮本地复验 · PWA-098、102–105

六种语言各有 68 条导入错误，含旧补丁要求的全部五个 PDF 文案键。当前测试还覆盖后加的日期冲突类型；归档的 67 键补丁仅作来源记录。`89c05504` 将缺少实测置信度的收据留给用户确认，保留已识别的文字和金额。Rails 与 TypeScript 共享夹具覆盖有分数和无分数两种输入。可识别为旧设备文字或 PDF 文字的历史结果同样需确认。更早记录若缺乏来源，不能反推当时分数是否实测。`1c103fdf` 调低只共享一个普通首词的商户匹配。

PWA-103 的合成商户 “Harbor North Books” 和 “Harbor North Dental” 均被现行 `Finance::Categorizer.merchant_key` 编为 `harbor north`。已接受的 ADR-004 与 ADR-010 规定新规则按个人、商户或交易对手范围匹配，保留旧键的读取和用户显式升级方式。两个商户只有模糊旧键时，现有记录不能证明用户原意；任何转换均须保留旧规则并由用户确认范围。此项交付为设计，未迁移历史规则。
