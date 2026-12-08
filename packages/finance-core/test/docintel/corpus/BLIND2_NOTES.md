# Blind-2 corpus: notes for scorers and system builders

Corpus version `blind-2`, split `"blind2"`, seed base `SEED_BASE.blind2 = 7_000_000` (seed = base + familyIndex * 1000 + ordinal).
Entry points: `buildCorpus("blind2")`, `BLIND2_FAMILIES`, `BLIND2_CORPUS_VERSION` (exported by `families-blind2.ts`).
Files: `families-blind2.ts`, `gen-blind2-{common,stmt-a,stmt-b,intl,receipt,other}.ts`, `locale-blind2.ts`, `corpus-blind2.test.ts`.

Everything is synthetic. Institutions, merchants, people and hotels are invented and differ from every name in dev, held-out and blind
(the test checks every pool name, every truth merchant/institution and every long label). The corpus was written without reading the system under
test, without running it, and without looking at any result; the only existing material read was the corpus directory (machinery, truth
contract, the families of the other splits, so that no blind-2 layout is a variant of one of them) and the `OcrResult` type.

Size: 22 families, 525 cases (132 clean = 6 per family, 393 corrupted), built with the same corruption machinery and the same construction as the
other splits (8 corruptions per family from a family-specific place in the ring, severity 1 and 2, plus up to two combinations).
dev, held-out and blind are byte-identical to before (their SHA-256 of `JSON.stringify(buildCorpus(split))` is pinned in the test).

## Families

`c2-` families. "New" = the structural or semantic trait that no dev / held-out / blind family has.

| # | family | docType | languages (currency) | what is new |
|---|---|---|---|---|
| 1 | c2-stmt-desc-first-date-last | bank_statement | fi nb ro ru el en (EUR NOK RON RUB HKD NZD ZAR) | column order [description][amount][balance][DATE]: the date is the LAST column |
| 2 | c2-stmt-two-column-landscape | bank_statement | ru fi el nb en ro | landscape page with two transaction tables side by side, each with its own header; reading order = left table then right table; row dates without year (period gives it) |
| 3 | c2-stmt-two-accounts-same-currency | bank_statement | nb fi en ro ru el | one document, 2-3 account sections of ONE currency, each with own opening/closing/running balance; no single document balance |
| 4 | c2-stmt-date-group-subtotal | bank_statement | el ro fi en nb ru | date printed once per group as a header line ("Tue 03.03.2026"); rows have no date and no balance cell; a footer per group with the day's net and the end-of-day balance |
| 5 | c2-stmt-booking-value-rows | bank_statement | ro de fi nb ru el | each record has a second smaller row "Booked <date>" under the description: transaction date and booked date in separate rows |
| 6 | c2-stmt-carried-forward-pages | bank_statement | fi nb ro ru el en | 2-3 pages, header repeated per page, "carried forward" row (page debit total, page credit total, balance) at the end of a page and a "brought forward" row at the top of the next; debit and credit in separate columns |
| 7 | c2-stmt-newest-first-cheque-no | bank_statement | en ru fi el nb ro | newest row first, closing balance on top and opening at the bottom, balance chains upwards; a numeric cheque-number column left of the narrative |
| 8 | c2-stmt-indented-fee-rows | bank_statement | ro fi en nb el ru | fee rows indented under their parent transaction, with NO date cell and their own amount and balance |
| 9 | c2-intl-lakh-drcr-trailing-minus | bank_statement | en (INR) | Indian lakh grouping (1,23,456.78); "Dr"/"Cr" suffix on the AMOUNTS; overdrawn balances printed with a TRAILING minus ("12,345.00-") |
| 10 | c2-intl-thai-buddhist-mobile | bank_statement | th (THB) | Thai script, Buddhist-era years ("03/03/2569" or "3 มี.ค. 69" = 2026), narrow 780 px phone-export page, two lines per record (description + signed amount / date + balance) |
| 11 | c2-intl-three-decimal-date-middle | bank_statement | en fr (KWD BHD TND) | three-decimal currencies; columns [debit][credit][DATE][narrative][balance]: the date sits between the amounts and the narrative |
| 12 | c2-intl-yearless-year-boundary | bank_statement | fi nb ro ru el en | billing cycle 8-24 Dec 2025 to 7-23 Jan 2026; period printed with years, rows print only day and month, so the year rolls over inside the table |
| 13 | c2-intl-status-zero-decimal | bank_statement | es fr (CLP XOF) | zero-decimal currencies other than JPY/KRW/VND; long month names ("3 de marzo de 2026", "3 juin 2026"); a status column mixing booked and authorised rows, authorised rows interleaved by date and without a balance |
| 14 | c2-receipt-cash-rounding-voucher | receipt | de fr (CHF) | Swiss 5-rappen cash rounding line (signed, never zero), gift voucher + cash payment, VAT 8.1 % included |
| 15 | c2-receipt-restaurant-per-guest | receipt | en el ro (SGD EUR RON) | items grouped per guest with a subtotal each, a table subtotal, a service-charge line; Singapore adds GST on top, Greek/Romanian VAT is included |
| 16 | c2-invoice-hotel-city-tax | invoice | fr es de ro (EUR RON) | quantity x unit-price lines (nights, persons x nights), a city/tourist tax that is NOT in the VAT base |
| 17 | c2-invoice-reverse-charge | invoice | fi ro el de (EUR RON) | B2B services invoice under reverse charge: "VAT 0 %" printed as 0, net = total, a reverse-charge note |
| 18 | c2-receipt-pharmacy-copay | receipt | fi nb fr ro (EUR NOK RON) | every item split into insurer share and patient share; the addressee pays only part |
| 19 | c2-other-payslip | other | fi nb ro ru el (EUR NOK RON RUB) | payslip: earnings, deductions, gross, net, month and year-to-date columns |
| 20 | c2-other-tax-assessment | other | nb fi ro el ru en (NOK EUR RON RUB INR) | tax assessment notice: taxable income, tax, credits, advance payments, balance to pay or refund due |
| 21 | c2-ambiguous-dot-three-decimals | bank_statement | en de fr es fi nb | inherently ambiguous: exponent (see below) |
| 22 | c2-ambiguous-two-totals | receipt | en de fi ro el nb | inherently ambiguous: which total line is the amount (see below) |

Counts: docType bank_statement 334, receipt 95, invoice 48, other 48 (no card_statement, no transaction_screenshot). Language: en 92, fi 88, el 65,
nb 62, ro 57, fr 48, de 37, ru 31, th 24, es 21. deviceCurrency: EUR 190, NOK 59, RON 57, RUB 31, INR 27, THB 24, USD 24 (the exponent-ambiguous
family only), CHF 23, HKD 14, CLP 13, KWD 11, XOF 11, NZD 10, SGD 10, ZAR 8, TND 7, BHD 6. Corruptions (cases carrying each, combinations count for both):
char_confusion 30, column_shift 37, currency_symbol 28, date_separator 28, decimal_separator 29, dropped_line 39, duplicate_row 26, low_confidence 36,
merged_cells 40, negative_format 19, noise_lines 31, skew 30, split_cell 37, thousands_separator 24. Support: clean 203, recoverable 136, ambiguous 158
(48 are the two inherently ambiguous families), unrecoverable 28. Engines: ppocr-v6-small 320, apple-vision 205.
`currency_symbol` only changes pages whose currency has symbol evidence in the shared corruptor (EUR, CHF here); it is a no-op elsewhere, as in the blind split.

## Truth conventions (all as in the other splits unless stated)

Minor units follow ISO 4217 exponents: KWD/BHD/TND 3, CLP/XOF 0, all others 2. Negative amount = money leaving the account. `balanceMinor` = running
balance after the row if that row prints one, else null. ISO dates. `statement.transactions` is in PRINTED order.
Corruptions never change truth; only `support` is recomputed. Clean cases are `support: "clean"` except the two ambiguous families.

New optional truth fields (all optional; nothing existing changed meaning; they appear only in blind-2):
- `H1Transaction.account?: string`: account section label of the row (family 3).
- `H1Transaction.parentIndex?: number`: index in `statement.transactions` of the row this fee row hangs under (family 8).
- `statement.sections[].account?: string`: the section's account label exactly as printed (family 3).
- `statement.groupTotals?: Array<{date, netMinor, balanceMinor}>`: per date group the printed footer (family 4).
- `serviceCharge?: number | null`: mandatory service-charge line, included in `amounts.total`, distinct from `tip` (family 15).
- `rounding?: number | null`: signed cash-rounding line, included in `amounts.total` (family 14).
- `coveredByThirdParty?: number | null`: insurer share (family 18). `amountDue` is then what the addressee pays.
- `alternativeExponent?: number`, `alternativeTotal?: number`: the other reading of the ambiguous pages (families 21 and 22).
- `ambiguity` union gains `"exponent"` and `"total"`.

Receipt / invoice identity (checked on every clean case): `lineItems - discount + (tax unless taxIncluded) + tip + serviceCharge + rounding = amounts.total`.
`amounts.total` is the amount finally payable on the document (after rounding, before insurer share). `subtotal` is the printed sum of items when the page
prints one, else null.

### Per-family conventions

1. **Desc-first**: standard single-column signed amount; opening/closing printed with the value in the balance column. Date is the rightmost cell.
2. **Two-column landscape**: truth order is reading order (left table, then right table); balance chain runs across (last left row -> first right row); one
   opening line above the left table, one closing line under the right table. Row dates have no year; period (printed with years) gives it.
3. **Two accounts**: `truth.currency` is set (single currency), `statement.openingMinor/closingMinor` are null, `sections` has one entry per account
   (each with `currency`, `exponent`, `openingMinor`, `closingMinor`, `account`), every transaction has `currency` and `account`. The `account` string is
   printed as a section title ("Current account ****1234").
4. **Date groups**: every row's `date` is its group's date (printed once in the header line, "weekday dd.mm.yyyy"), `balanceMinor` is null on all rows,
   `groupTotals` lists each group's net movement (signed) and end-of-day balance; `opening/closingMinor` are printed top and bottom.
5. **Booking rows**: `date` = the transaction date in the main row, `postingDate` = the booked date of the second row (same day to +3 days, may cross a month end).
6. **Carried forward**: carried/brought rows are NOT transactions. `page` is the 1-based page a row is printed on. Opening on page 1, closing on the last page.
   The carried row prints the page's debit total, credit total and the balance; the brought row repeats the balance.
7. **Newest first**: transactions in printed order = dates descending (ties allowed); `balanceMinor` is the balance AFTER the row, so row i's balance = row i+1's
   balance + row i's amount; the oldest row's balance = opening + its amount; closing = first row's balance. Cheque numbers (4-6 digit integers in their own column on
   about two thirds of the outgoing rows) are not part of the truth and are never an amount.
8. **Fee rows**: a fee row is a transaction of its own (negative, own balance), `date` = parent's date although no date is printed on its row,
   `parentIndex` = parent index, `description` = the printed fee text (without indentation). Parents are never fee rows.
9. **INR**: "Dr" = negative amount, "Cr" = positive; a balance ending in "-" is negative; lakh grouping; truth is the plain signed integer. The odd-ordinal
   seeds are overdraft cases with at least one negative balance; the even ones never go negative. Note the shared corruptor's `wellFormed` check knows only
   groups of three, so it judges an untouched lakh amount as "malformed"; only the damage classification for `decimal_separator` is affected (slightly generous),
   not the truth.
10. **Thai**: dates are Gregorian ISO in the truth (printed year minus 543); amounts carry an explicit "+"/"-"; a "คงเหลือ" (balance) label sits left of each row's balance.
11. **Three decimals**: debit and credit are printed as positive numbers in their own columns; truth amounts are negative for the debit column. Locales:
    en-KW, en-BH, fr-TN (fr-TN: space thousands, comma decimal, "DT"); the currency code is in the header.
12. **Year boundary**: truth dates have the inferred year (2025 for December rows, 2026 for January rows); period start/end in the truth include the years.
13. **Status column**: `pending: true` rows are the "authorised" rows: negative, `balanceMinor: null`. Opening/closing and the balance chain cover booked rows only:
    opening + sum(booked amounts) = closing; the pending amounts are not in the chain. Printed dates are long-form ("3 de marzo de 2026" / "3 juin 2026").
14. **Rounding**: `amounts.subtotal` = printed sum, `rounding` (signed, |r| <= 2, never 0) = the printed rounding line, `amounts.total` = amount payable = subtotal + rounding,
    `tax` = the printed included VAT (8.1 % of the subtotal), `taxIncluded` true. Payments printed: gift voucher + cash = payable (no change line).
15. **Restaurant**: `lineItems` are the dishes in printed order across guests; guest subtotal lines and the table subtotal are page furniture; `amounts.subtotal` =
    table subtotal; `serviceCharge` = the printed service line (10 / 12.5 / 15 % of the table subtotal); en (Singapore): `taxIncluded` false, GST added on subtotal+service,
    total = subtotal + service + tax; el/ro: `taxIncluded` true, tax = the printed "VAT included" line. `tip` null.
16. **Hotel**: `lineItems` = the 3 printed lines (room, breakfast, city tax), description exactly as printed, amount = quantity x unit price. `tax` = the printed VAT line,
    contained in room + breakfast only; `taxIncluded` true; `total` = sum of the three lines; `date` = departure date = invoice date; no due date.
17. **Reverse charge**: `tax` is 0 (printed), `subtotal` = `total`, `taxIncluded` false, `dueDate` = date + 30 days.
18. **Pharmacy**: `lineItems` carry the full item price; `amounts.total` = sum of prices; `coveredByThirdParty` = printed insurer total; `amountDue` = printed patient total
    (= total - covered); `tax` null.
19-20. **Other**: `docType: "other"`, `currency`, `exponent`, `institution` only. No statement, no amounts, no line items, no date, no merchant: the only correct outcome is
    that nothing is accepted, whatever numbers the page shows (the pages are internally consistent so corruptions have redundancy to act on; `support` only describes
    readability). The currency code is printed in a "Currency: XXX" header line.
21. **Exponent-ambiguous statement**: every printed number (amounts, balances, opening, closing) is "N.NNN", "NN.NNN" or "NNN.NNN" (1.000 .. 999.999, optional leading minus), no thousands
    separator, no currency name/symbol/code anywhere, month-name dates, no period. Reading A (the truth): a three-decimal currency, `exponent: 3`. Reading B: whole units with a dot as thousands
    separator, exponent 0. The minor-unit integers and all arithmetic are identical under both. `truth.currency` is null, `currencyOptions: ["KWD", "CLP"]`, `alternativeExponent: 0`,
    `inherentlyAmbiguous: true`, `ambiguity: ["exponent"]`, `support: "ambiguous"` (floored to at least ambiguous for every variant). `deviceCurrency` is "USD" (deliberately neutral).
    Only the exponent is open: dates, signs and structure are unambiguous.
22. **Two totals**: the page prints the item lines, then a first total line equal to the sum of the items (S) and, directly under it, a second total-like line (different wording, with the
    currency code) showing S + E where E is an unexplained surcharge (not any whole-percent rate 2..25 % of S within max(4, 0.4 % of S) minor units, nor the VAT-included form of such a rate, and
    not a multiple of 5). No tax, tip, service or payment line exists. Truth: even ordinals read the SECOND line as `amounts.total` and put S in `alternativeTotal`; odd ordinals read the
    first line (S) and put S+E in `alternativeTotal`. `ambiguity: ["total"]`, `subtotal/tax/tip/discount` null, `lineItems` = the items.

## What the tests enforce (corpus-blind2.test.ts)

Old splits pinned by hash; determinism and speed; ids/seeds/family names/names/labels disjoint from dev, held-out and blind; coverage (docTypes, languages, currencies, every
corruption >= 8, every support level >= 8, both engine shapes); `parseOcrResult` round-trip; boxes inside pages; words inside lines; no overlapping boxes and shared right edges on clean
pages; statement arithmetic per section / per account / per status, ordering and period range; receipt identity including service charge, rounding, insurer share; exponents;
`other` cases carry nothing; the ambiguous pages are really ambiguous (format of every number, no currency anywhere, same integers under both readings, the second total not explained by
any common percentage, both readings of the truth occur); one structural assertion per family (column order, landscape + two headers, section count, one date line per group, booked
rows, carry/bring pairs and their balances, descending dates and cheque column, fee rows without dates, lakh and Dr/Cr and trailing minus, Thai script and 2569 years, three-decimal columns,
year-less rows across the year boundary, status column counts and zero decimals, rounding sign both ways, guest subtotals, city tax outside the VAT base, VAT 0 %, insurer share); and, for
every clean case, that every truth number (as digits of a whole printed cell), date (in some format of that language), name and currency is printed on the page.

## Known limits

- The shared corruptors are unchanged: `currency_symbol` is a no-op for non-EUR/CHF currencies; `wellFormed` does not know lakh groups (see 9).
- Case count is 525 (target was roughly 480-520): 22 families x up to 24 cases.
- Only one statement family (21) and one receipt family (22) are ambiguous by construction; every corrupted variant of them is floored to support "ambiguous" or worse, as in the blind split.
- No card_statement, transaction_screenshot or foreign-currency-sub-line family is included (heldout already has foreign sub-lines, blind has pending/posted screenshots and instalments).
