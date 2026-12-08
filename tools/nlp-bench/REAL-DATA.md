# Evaluating the NLP engine on your own statements (local only)

**Status: there are no real-data results yet.** This is the tool and the procedure. Every figure in
`RESULTS.md` is from the synthetic corpus. The only run of this tool so far used a synthetic CSV
(`tools/nlp-real-eval/fixtures/synthetic/`) to prove it works end to end; those numbers say nothing about
real statements and are not recorded anywhere.

The code is in `tools/nlp-real-eval/` (it reuses `tools/nlp-bench/metrics.ts` and `systems.ts`; the synthetic
bench is untouched). It makes no network calls and uses no external AI.

## What it protects

- **Real data never enters Git.** Inputs are read from a path outside the repository, for example
  `~/.billieweather-eval/`. The tool refuses to read an input inside the repo (only the synthetic fixture
  directory, and only with `--synthetic`).
- **Row-level output is private.** Per-row output (`--rows`), the aggregate report files and the run log go to
  `--out` (default `~/.billieweather-eval/out`). The tool refuses an `--out` inside the repository or inside any
  Git work tree. `.gitignore` also lists `.billieweather-eval/` and the in-repo output names as a second guard.
- **Stdout and the report are aggregates only.** No description, merchant text, account or name is printed.
  A breakdown group with fewer than 5 labelled rows (`--min-cell`) reports only its size.
- **Everything is sanitized on read**, before scoring or writing (see below).

## 1. Export your statements

Put the file in `~/.billieweather-eval/` (create it, `chmod 700`). Two options.

**A. The app's CSV export** (Reports / Transactions export, `Finance::TransactionCsv`). Columns: Date, Account,
Merchant, Description, Category, Amount, Currency. It does **not** say who chose each category, so by default every
row is *unlabeled*. If you have reviewed the categories in that export and stand behind them, say so explicitly:
`--mapping billie-export --default-source user`.

**B. A read-only query on a copy of the local SQLite database** (gives provenance, so it is the better source).
Copy the Dev or Stable `.sqlite` file somewhere private first and query the copy; the tool never opens the app's
own database.

```sh
sqlite3 -readonly -header -csv ~/.billieweather-eval/copy.sqlite "
  SELECT t.description, t.amount_cents, t.currency, t.category, t.category_source, t.kind,
         t.normalized_merchant, s.institution, a.account_type, 'app' AS format
  FROM transactions t
  LEFT JOIN statements s ON s.id = t.statement_id
  LEFT JOIN accounts a ON a.id = t.account_id
  WHERE t.deleted_at IS NULL" > ~/.billieweather-eval/statements.csv
```

(Adjust the `format` expression if you store the statement format, for example `pdf`, `csv`, `ofx`.) This is the
`billie-sqlite` mapping.

**Any other CSV**: write a mapping file (JSON, kept next to your data):

```json
{ "description": "Memo", "debit": "Withdrawals", "credit": "Deposits", "currency": "Ccy",
  "category": "My category", "categorySource": "Who set it", "institution": "Bank",
  "defaults": { "format": "csv", "institution": "Bank X" } }
```

Fields: `description`, `amount` or `debit`+`credit`, `amountUnit` (`major` or `minor`), `currency`, `category`,
`categorySource`, `kind`, `merchant`, `institution`, `format`, `accountType`, and `defaults` for constants.
Parentheses, trailing minus, `1,234.56` and `1.234,56` amounts are understood.

## 2. Labels: what counts as ground truth

Only a category whose source is `user` or `manual` (override with `--truth-sources user`) is ground truth.
`rule`, `auto`, `ai`, `file`, `region`, `legacy` and unknown sources are never used to compute accuracy; they
are reported as **unlabeled coverage** (counts by source, per split). The category must be a default category
key (`food.coffee`), a default name (`Coffee & tea`, any app language), or a path (`Food & dining › Groceries`).
A label at parent level counts any child as right. Custom categories are counted as "user label not in default
taxonomy" and left out; give `--category-map map.json` (`{"my bucket": "shopping.hobbies"}`) to map them.

## 3. Run

```sh
tools/nlp-real-eval/run.sh --input ~/.billieweather-eval/statements.csv --mapping billie-sqlite --rows
tools/nlp-real-eval/run.sh --input ... --set validation        # after tuning on dev
tools/nlp-real-eval/run.sh --input ... --held-out              # sealed: once, when the engine is frozen
```

Options: `--mapping <preset|file.json>` (presets `billie-sqlite`, `billie-export`, `generic`), `--out DIR`,
`--set dev|validation`, `--held-out`, `--rows`, `--system baseline|v2-engine|v2`, `--truth-sources`,
`--category-map`, `--min-cell N`, `--default-source`, `--institution`, `--format`.

**Splits.** Rows are assigned to dev (60%), validation (20%) or held-out (20%) by a SHA-256 of the merchant key
(the first informative word after processor prefixes such as `SQ *`, `支付宝-`; the first four characters for
Chinese). The key ignores store numbers, cities and the engine, so a lexicon change never moves a row and a
merchant never straddles splits. **Held-out is sealed**: it is refused unless `--held-out` is given. Every run
appends to `runs.jsonl` in the output directory: time, split, lexicon version, git commit, SHA-256 of the input
file (not its content), row counts. Held-out runs are counted and printed. Look at the held-out set once.

**Systems** are the same three as the synthetic bench: `baseline` (finance-core Categorizer with `nlp: false`),
`v2-engine` (the engine alone) and `v2` (what ships).

## 4. What it reports (per system, labelled rows only unless noted)

accuracy, precision (of what was filed), recall, **wrong-auto rate** (wrong category filed, over labelled rows,
and over filed rows), abstention (left uncategorized), top-3, macro F1, parent-category accuracy,
subcategory accuracy (exact, and given the parent was right), transaction-kind accuracy (only rows that carry a
kind), merchant resolution (share of all rows in the group where a known merchant was resolved; and the hit rate
against a confirmed `merchant` column when given), **high-confidence wrong** (filed at or above the manifest
`apply` threshold, plus a per-band table with edges derived from the manifest `suggest`/`apply` thresholds; the
legacy categorizer has no score and counts as applied), and **reporting impact**: how many rows, what share of
the absolute amount (and absolute minor units per currency) would land in a different income / expense / transfer
bucket than your label. Breakdowns: language (the engine's `detectLanguage` field, read generically: `language`
if present, else `lang`), institution, statement format, transaction kind (yours if given, else inferred) and
merchant type (known merchant, known via processor, recognized with no merchant such as a person-to-person
line, unresolved).

## 5. The sanitizer

`tools/nlp-real-eval/sanitize.ts` runs on every description before it is scored or written. It masks emails;
card numbers (full numbers go; an already-masked `XXXX-1234` keeps only its last 4); labelled account numbers
(`ACCT`, `账号`, `卡号`); phone numbers (international, US forms, mainland China mobiles); digit runs of 6 or more;
reference IDs (`REF`, `CONF#`, `订单号`, `流水号`, mixed letter-digit codes of 8 or more); and personal names in
person-to-person lines (`ZELLE TO ...`, `VENMO ...`, `转账给...`, `收款人...`, honorific forms such as `张先生`).
Merchant names and descriptor words are kept. The engine is given a neutral rendering (digits become zeros, names
and emails vanish) so it is not scored on placeholder words; the private row file shows readable tags (`[NAME]`).
Amounts are not sanitized (they are needed for the reporting-impact figure) but are only ever summed.

## Limitations

- The sanitizer is rule based. A name that is not near a P2P lead-in, or an unusual identifier, can pass through.
  Hence row-level output stays private and outside Git; review your first `--rows` file before sharing anything.
- The engine sees sanitized text, not the original, so results approximate the app slightly (a store number is
  not available to it).
- Merchant-key splitting is a heuristic. Two spellings of one brand that start with different words can land in
  different splits.
- Label quality bounds the result: a `user` category the person chose carelessly counts as truth.
- No calibration or per-language claim can be made until the owner runs this on enough real labelled rows.
