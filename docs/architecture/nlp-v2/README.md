# Financial NLP and classification engine (V2)

Campaign BW-F12, 2026-12. This is how BillieWeather reads a transaction line and decides what it is.
Decisions and their reasons are in the ADRs next to this file; measurements are in
[tools/nlp-bench/RESULTS.md](../../../tools/nlp-bench/RESULTS.md).

## What it does

Given a description, an amount and (if known) the kind of account, the engine answers:

- the **category** to file (a key of `schema/default-categories.json`), or none;
- a **suggestion** when the evidence is too thin to file;
- the **merchant**: which business, by which of its names, or a display name for an unknown one;
- the **accounting movement**, if the line is one (fee, interest, payroll, card payment, transfer …);
- a **score** and **band** (evidence strength, not a probability: ADR-003);
- the **evidence**: which lexicon entries matched which words;
- **reasons** for uncertainty (`unknown_merchant`, `conflicting_terms`, `approximate_merchant_name` …);
- how far a **correction** of this line may reach (ADR-004).

It reads the lexicon and its arguments, nothing else: no database, no network, no model. One line takes
about 15 microseconds in TypeScript and 0.2 milliseconds in Ruby.

## Where the code is

| Part | TypeScript (clients, offline) | Ruby (server) |
| --- | --- | --- |
| Folding, phrase matching, edit distance | `packages/finance-core/src/nlp/fold.ts` | `app/services/finance/nlp/fold.rb` |
| Lexicon loading and validation | `src/nlp/lexicon.ts` | `nlp/lexicon.rb` |
| Description normalization | `src/nlp/normalize.ts` | `nlp/normalize.rb` |
| Merchant resolution | `src/nlp/merchant.ts` | `nlp/merchant.rb` |
| Layered classifier | `src/nlp/classify.ts` | `nlp/classify.rb` |
| Output both must agree on | `src/nlp/parity.ts` | `test/services/finance/nlp/parity_test.rb` |
| Where it is used | `src/categorizer.ts` (`explain`), `src/rules.ts` | `app/services/finance/categorizer.rb`, `app/models/finance/merchant_rule.rb` |
| Preview for stored rows | — | `nlp/backfill_preview.rb`, `lib/tasks/finance_nlp.rake` |
| Model layer L4 (off by default, ADR-008) | — | `nlp/escalation.rb` (which open lines may go to a model), `nlp/l4_adapter.rb` (request, validation, proposals) |

Lexicon: `packages/finance-core/schema/nlp/*.json` (ADR-001). Parity fixture:
`packages/finance-core/fixtures/nlp/engine-cases.json`. Benchmark: `tools/nlp-bench/`.

## The pipeline

```
description ─► normalize ─► resolve merchant ─┐
amount, account type ─────────────────────────┼─► classify ─► category, suggestion, score, evidence, reasons
lexicon (+ the person's own entries) ─────────┘
```

### 1. Normalization (`normalizeDescription`)

The original text is never changed; every step is recorded in `steps`.

1. **Clean**: control and format characters removed, spaces collapsed, at most 512 characters.
2. **Leave out instruction-like text** and written-out category keys (ADR-006).
3. **Fold** (rule F1): NFKC, lower case, Latin accents and apostrophes removed, "&" between letters
   dropped ("AT&T" → "att"), punctuation to spaces, a space between CJK and Latin text and between letters
   and long digit runs. Lexicon phrases are folded the same way.
4. **Strip prefixes**, up to four: payment channels ("POS DEBIT", "消费") and one payment processor
   ("SQ *", "PAYPAL *", "支付宝-"). A processor form marked `star` counts only directly before a "*".
   The processor is kept as a fact about the line; the merchant text starts after it.
5. **Pull out** the store number ("#1234"), a trailing US state or country code, and reference codes.

### 2. Merchant resolution (`resolveMerchant`)

Cheapest and most certain first; each result says how it matched.

| Method | Example | Score |
| --- | --- | --- |
| `name` at the start of the merchant text | "STARBUCKS STORE 1234" | 0.95 |
| `name` further in | "ACH DEBIT … COMCAST" | 0.85 |
| `weak_name`: an ordinary word that is also a brand, only at the start | "TARGET 00012345" | 0.75 |
| `compact`: the name written without or with odd spaces | "TRADERJOES", "TARG ET" | 0.9 |
| `ocr`: after undoing OCR confusions (0/o, 1/l/i, 5/s, rn/m, vv/w) | "WH0LEFDS", "L0WES" | 0.85 |
| `fuzzy`: one edit (two for names of 11 letters and more) | "STARBUKS" | 0.72 / 0.6 |
| `cjk_fuzzy`: one misread character in a Chinese name | "肯德墓" | 0.72 / 0.6 |

Approximate methods look only at the first words of the merchant text, refuse a tie between two
businesses, and never match across different lengths for short names ("DISCOVER" is not "DISCOVERY+").

An entity can be a single business or a **group** of brands of one kind (the matched brand is reported).
A service is its own entity with a `parent`: Uber Eats is not Uber, AWS is not Amazon, the App Store is not
the Apple Store. A line through PayPal or Alipay reports the processor and the merchant behind it.

### 3. Classification (`FinancialNlp#classify`)

In order (ADR-002): the person's own entries → accounting movements → the business → descriptive terms →
a one-trade processor → a weak term as a suggestion. Context runs throughout: money in is a purchase
category only on a card account or with refund wording.

When evidence disagrees the engine lowers the score and says why, instead of picking silently:

- two descriptive terms from different root categories → `conflicting_terms`, 0.6 (suggestion only),
  unless one kind is named more often (0.7);
- a brand that sells across categories with no further hint → the brand's default, or no category
  (`ambiguous_merchant`) with the alternatives as candidates;
- a one-word brand followed by another trade → the trade decides, `brand_word_in_other_sense`, at most 0.75.

## How the categorizer uses it

`Categorizer#explain` (TypeScript) and `Finance::Categorizer#categorize` (Ruby) keep their existing order
and add the engine at two places:

1. remembered rule of the person (unchanged, first);
2. **engine: accounting movement** (a category, or "deliberately none" for money going out to a person or by check);
3. structural recognition (unchanged);
4. approved personal learning and reviewed overrides (unchanged);
5. **engine: business or descriptive term, at or above the apply threshold**;
6. keyword lists, gap-filling knowledge, regional rules (unchanged, now a fallback; skipped for a line with instruction-like text);
7. Uncategorized.

`explain` returns the engine's full reading in `nlp` (Ruby: `Categorizer#nlp_reading`) and the new reason
`"nlp"`. `nlp: false` gives the keyword lists alone. Stored rows are not re-filed automatically (ADR-005).

## Changing the lexicon

1. Edit a file in `packages/finance-core/schema/nlp/`. Lower case, as people write it. A business goes in
   a `merchants.*.json` entity (`a` strong names, `w` weak names, `cat`, `alt`, optional `parent`,
   `yields`, `group`); a word that describes a trade goes in `terms.json`; wording of an accounting movement
   goes in `semantics.json` and needs a second reader, because it can move money out of the totals.
2. `cd clients/universal && npx vitest run ../../packages/finance-core/test/nlp`. The validator names any conflict.
3. Refresh the parity fixture: `UPDATE_NLP_FIXTURES=1 npx vitest run ../../packages/finance-core/test/nlp/parity.test.ts`
   and read the diff: every changed line is a classification that changed.
4. `mise exec -- bin/rails test test/services/finance/nlp` (the Ruby engine replays the fixture).
5. `tools/nlp-bench/run.sh --set dev --system all` and `--set validation`: no new wrong category.
6. Bump `manifest.json` `version`.

Do not tune against `tools/nlp-bench/corpus/heldout.jsonl` or read its cases: it is the only measure of
how the engine does on lines its authors have not seen.

## Limits (known, not hidden)

- The benchmark is synthetic. No real statement was used, so real-world accuracy is unmeasured (RESULTS.md).
- Languages: English and Chinese (Simplified and Traditional) are covered in depth; German, Spanish,
  French, Italian, Japanese and Korean only through common trade words and major brands.
- Merchants: about seven thousand names in seven files (global, us, cn, hktw, jp, kr, intl), written by hand by one author and checked only on synthetic cases; the regions added in lexicon 2026.12.3 to 2026.12.8 have in-sample dev cases only until an independent set exists (campaign row D7). A local business is recognized only by a descriptive word in its line.
- The score is ordinal (ADR-003).
- Amounts are used only for their sign. Amount ranges, dates and recurrence are not evidence yet.
- Character offsets differ between the ports for characters outside the Basic Multilingual Plane; such
  lines are classified the same in every tested case, and offsets are not part of the shared output.
- A person's phrase-level entries and counterparty rules need storage that this campaign did not add (ADR-004).
