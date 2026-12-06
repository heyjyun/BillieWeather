# Agent G — yearless statement dates in OCR drafts (Stage F A9)

Session label `claude-e5a1502e-g`, lead `claude-e5a1502e`. Synthetic documents only.

## Problem and root causes

1. **Yearless dates were rejected (de/es/fr/zh-Hans/zh-Hant/en statements).** The rows print day and month
   only (`02.10.`, `01/06`, `08/04`, `03-01`) and give the year only in the period line. `universal/dates.ts`
   `parseDate` needs a year, so every row became `date_unreadable` (error) and was rejected. The text-PDF path
   already had `StatementYearResolver` (pdf.ts), but it reads English labels and `MM/DD` only, and OCR drafts
   never used it.
2. **ja-statement stopped at `needs: ["mapping"]`.** The headings `お支払い` / `お預かり` were not aliases
   (only `お支払金額` / `お預り金額`), so no amount column was found and no header row was detected. The
   opening balance `前月繰越` was not an opening-balance label, so the first row could not be proven.
3. **ko-statement stops at `needs: ["mapping"]` because of the engine, not the mapping.** The product-wasm
   PP-OCRv6 build reads the Korean text as other glyphs (`号`, `H`, `丕7|`), so no heading can be recognised.
   There was a mapping gap too: `날짜` (the heading on the synthetic page) was not a date alias. That is fixed,
   but this fixture still needs an engine that reads Hangul.

## What changed

- `packages/finance-core/src/statementYear.ts` (new): `StatementYearResolver` moved out of pdf.ts unchanged, and
  generalised. A `PeriodReader` (label regex + full-date reader) can now be passed in. The default is the
  English Rails wording, so text-PDF behaviour is identical. The new `startDate` is the earliest labelled date.
  The new `datesWithin(month, day, slack = 7)` returns every reading inside the confident period window.
  `pdf.ts` imports it and re-exports `StatementYearResolver`, so the public API is unchanged.
- `packages/finance-core/src/universal/period.ts` (new):
  - `periodReader(order)` reads multilingual labels (Zeitraum, période/periode, período/periodo, period,
    期间/期間/対象期間, 账单周期, 기간/조회기간/거래기간, plus the English ones). It reads full dates written as
    `yyyy年m月d日`, `yyyy년 m월 d일`, `yyyy-mm-dd` / `yyyy.mm.dd`, month names, and numeric `d/m/yyyy`.
    Numeric dates use the order the line proves (a part above 12), otherwise the person's chosen order,
    otherwise none (no guess).
  - `ocrStatementPeriod` returns a confident period only.
  - `yearlessOrder` decides the column's day/month order. A person's choice wins. Otherwise an order is taken
    when it puts at least one value inside the period and the other order puts none there, or when it puts
    every value inside and the other order fewer than half. If both orders fit, the result is ambiguous and
    `needs: dateOrder` is set.
  - `resolveYearless` gives a row a year only when exactly one reading falls in the window.
- `universal/dates.ts`: new `yearlessShape` (`02.10.`, `01/06`, `03-01`, `8月4日`, `7월 1일`, `4 Oct`) and
  `monthFromName`.
- `universal/normalize.ts`: this applies **only to OCR formats (`image`, `pdf_scanned`)**. A yearless date with
  a resolved year gets the info issue `date_year_inferred` {from, to}. It can still be `ocr_unverified`,
  `low_confidence` and so on under the existing rules. If no period is found, the row is outside the period,
  or the year is ambiguous, the row gets `date_year_missing` (error, rejected, the person can enter the date).
  An unproven order gives `date_order_ambiguous` plus `needs: dateOrder`. CSV/XLSX/text PDF are unchanged:
  a test checks that yearless CSV values are still `date_unreadable`. Posting dates use the same resolution
  silently.
- `universal/schema.ts`: issue codes `date_year_inferred`, `date_year_missing`. Messages for both are in
  `clients/universal/src/i18n/universal.ts` (en, zh-CN, zh-TW, ja, ko, es).
- `universal/mapping.ts`: aliases `お支払い/お支払/お引出` (debit), `お預かり/お預り/お預入` (credit), `날짜/일자`
  (date). Opening labels `前月繰越|前回繰越|繰越残高|전월 이월|이월 잔액`; closing labels `次月繰越|翌月繰越|차월 이월`.

## Evidence (createOcrDraft on the frozen engine output, today = 2026-12-31)

Each document has 16 truth rows. The 17th draft row is the closing-balance line, which is rejected both
before and after the fix. Columns: correct = date, amount and balance all equal a truth row.

| document | before: correct / valid / review / rejected / acceptedWrong | after: correct / valid / review / rejected / acceptedWrong |
| --- | --- | --- |
| de-statement | 0 / 0 / 0 / 17 / 0 | 16 / 16 / 0 / 1 / 0 |
| es-statement | 0 / 0 / 0 / 17 / 0 | 16 / 16 / 0 / 1 / 0 |
| fr-statement | 0 / 0 / 0 / 17 / 0 | 16 / 16 / 0 / 1 / 0 |
| ja-statement | 0 rows, needs mapping | 16 / 16 / 0 / 1 / 0 |
| ko-statement | 0 rows, needs mapping | 0 rows, needs mapping (engine gap) |
| zh-Hans-statement | 0 / 0 / 0 / 17 / 0 | 16 / 16 / 0 / 1 / 0 |
| zh-Hant-statement | 0 / 0 / 0 / 17 / 0, needs decimal | 16 / 16 / 0 / 1 / 0, still needs decimal |
| en-statement-columns | 0 / 0 / 0 / 17 / 0 | 16 / 16 / 0 / 1 / 0 |

Negative control: with the period line removed, no row is non-rejected and every row has `date_year_missing`.
Year boundary: the German page with its dates moved to 16.12.2026–15.01.2027 reads 16/16 correct.

Reproduce:
`cd clients/universal && OCR_YEARLESS_REPORT=$TMPDIR/report.json npx vitest run --maxWorkers=2 test/ocrYearlessStatement.test.ts ../../packages/finance-core/test/yearlessDates.test.ts`

Fixture: `clients/universal/test/ocr-fixtures/yearless-statements.json` (31 KB). It was generated from
`tools/ocr-bench/results/raw/product-wasm@a2main.jsonl` and `tools/ocr-bench/fixtures/truth.json`.

## Status

DONE: commit e08fb566. Tests: the required suite has 50 files / 993 tests passing, `tsc --noEmit` reports 0 errors, and the i18n/import UI tests pass (5 files / 43 tests).

## Open gaps / requests

- Done in e08fb566 with the lead's approval: `clients/universal/test/ocrCurvedStatement.test.ts` line 45 used to
  assert "asks a question or no row valid". That only held because yearless dates rejected every row. It now
  asserts "asks a question, or rows were read and none was accepted wrong". de-statement-curve now reads 16/16
  correct and valid.
- ja-statement: currency falls back to the device currency (EUR). The `¥` appears only on the closing line in the
  body, and the preamble has no currency. zh-Hant still asks for the decimal separator (amounts without decimals).
  Both are existing currency-detection behaviour and out of scope.
- ko-statement needs an engine that reads Hangul (product-wasm reads it as other glyphs).
- A period printed without a label (for example only `2026.07.01 - 2026.07.28`) is deliberately not used.
