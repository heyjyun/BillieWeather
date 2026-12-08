# NLP V2 — benchmark results

Campaign BW-F12, lexicon 2026.12.1, measured 2026-12-08. Reproduce any figure with
`tools/nlp-bench/run.sh --set <dev|validation|heldout> --system all`. Raw output: `results/*.json`.
Nothing here was measured on real statements; see "What these figures do not show".

## The three sets

| Set | Cases | Written by | Role |
| --- | --- | --- | --- |
| `dev` | 429 | the engine's author | Built alongside the engine. In-sample: shows the engine does what was intended, nothing more. |
| `validation` | 360 | an independent agent, from the labelling guide and the taxonomy only | Read after the engine existed. Its first run is a generalization figure; its errors were then used to improve the engine, so later runs are tuned. |
| `heldout` | 480 | another independent agent, same inputs | Blind. Its cases were never read by the engine's author; only aggregate figures were looked at, once the engine was frozen. The generalization figure. |

All lines are synthetic, written to look like card, bank, wallet, OCR and hand-typed descriptions in
English and Chinese, with labels under [LABELING.md](LABELING.md).

Systems: **baseline** is the categorizer as it was before the campaign (keyword lists; `nlp: false`).
**baseline + region** gives it the statement region a person could have chosen (TypeScript only).
**engine** is the NLP engine alone. **categorizer** is what ships: the engine inside the categorizer, with
the keyword lists as a fallback.

## Held-out set (480 cases) — the figures to quote

| Metric | Baseline | Baseline + region | Engine alone | Categorizer (ships) |
| --- | --- | --- | --- | --- |
| Accuracy (right category or right abstention) | 43.1% | 50.4% | 93.1% | **94.0%** |
| Precision (of what was filed, how much was right) | 83.8% | 85.5% | 97.5% | **96.9%** |
| Recall (of what should be filed, how much was) | 37.3% | 46.2% | 92.5% | **94.0%** |
| Exact subcategory | 20.3% | 21.4% | 86.2% | **86.3%** |
| Wrong category filed (error rate) | 6.5% | 7.1% | 2.1% | **2.7%** |
| Coverage (lines given a category) | 39.8% | 49.0% | 84.6% | 87.1% |
| Unknown lines correctly left alone | 92.2% | 91.1% | 98.1% | 93.9% |
| Macro F1 over root categories | 41.2% | 47.1% | 94.3% | 94.8% |
| Kind of movement (expense, income, transfer, refund …) | 92.3% | 92.3% | 97.7% | 97.7% |
| Merchant resolved | 18.6% | 18.6% | 84.6% | 84.6% |

Counts for the categorizer: of 480 lines, 13 were filed in a wrong category (10 wrong, 3 on lines that should
have been left alone), against 31 for the baseline. The keyword-list fallback behind the engine buys 1.5 points
of recall for 0.6 points of precision and 4 points of unknown-line detection; that trade is owner decision OD-4. By kind of line, the largest gains are where the baseline had nothing: fees,
loans, taxes, cash, travel, education, family, Chinese-language lines and OCR-damaged lines.

Where the engine is still weak on this set (from the per-tag table, not from reading cases): card-payment
lines (about three in four right), abbreviated descriptors (about four in five), income lines other than
payroll (recall about 74%).

## Validation set (360 cases)

| Metric | Baseline | Engine, first contact | Engine, after fixes (tuned) | Categorizer, after fixes (tuned) |
| --- | --- | --- | --- | --- |
| Accuracy | 38.6% | 86.9% | 96.1% | 96.1% |
| Precision | 81.3% | 92.9% | 97.7% | 97.0% |
| Recall | 28.9% | 86.1% | 96.7% | 97.4% |
| Exact subcategory | 18.3% | 80.5% | 90.1% | 90.1% |
| Error rate | 5.6% | 5.6% | 1.9% | 2.5% |
| Merchant resolved | 13.5% | 92.2% | 93.8% | 93.8% |

First contact is what the engine scored on lines it had not seen, before any change: 12 points below the
in-sample dev figure. The errors fell into classes, each fixed by a general rule and covered by a test
("lessons from the validation set" in `engine.test.ts`): a brand word used in another sense, text addressed
to a classifier, one misread Chinese character, short misread names, disagreeing descriptive terms, and
descriptive words in German, Spanish, French and Japanese. The held-out result (93.1% for the engine alone)
was measured after these fixes and sits between first contact and the tuned figure, as expected.

Label disagreements left alone (the engine's answer is defensible and was not bent to the label): Toast
(`TST*`) lines are filed as restaurants; 7-Eleven is "food"; a bare "deposit" is not income; Amazon Prime
is undecided; Spotify is streaming.

## Development set (429 cases, in-sample)

| Metric | Baseline | Baseline + region | Engine alone | Categorizer |
| --- | --- | --- | --- | --- |
| Accuracy | 45.7% | 54.8% | 99.1% | 99.5% |
| Precision | 91.8% | 91.8% | 100% | 99.8% |
| Recall | 42.1% | 52.3% | 99.0% | 99.8% |
| Error rate | 3.5% | 4.4% | 0% | 0.2% |

These are not generalization figures and should not be quoted as accuracy.

## Score ranges (reliability)

How often a filed answer was right, by score range (ADR-003: the score is ordinal, not a probability).

| Score | Held-out: answers, right | Validation (tuned): answers, right |
| --- | --- | --- |
| 0.70 – 0.80 | 19, 94.7% | 16, 75.0% |
| 0.80 – 0.90 | 88, 98.9% | 100, 100% |
| 0.90 – 0.95 | 61, 96.7% | 25, 100% |
| 0.95 – 1.00 | 238, 97.5% | 158, 98.1% |

Every filing range was right 93% to 100% of the time except the lowest range on the validation set. The
ranges are not strictly ordered on the held-out set (0.8–0.9 did better than 0.95–1.0), which is one more
reason not to read the score as a probability. Bins of 16 to 25 answers are small: each answer is worth 4 to 6 points.

## Speed and cost

| | TypeScript (Node 26, Apple Silicon) | Ruby 4.0 |
| --- | --- | --- |
| Load the lexicon | 30 ms, about 2.5 MB of heap | about 140 ms with Rails autoloading |
| One line: median / mean / 95th / 99th percentile | 12 µs / 20 µs / 54 µs / 93 µs | 49 µs / 82 µs / 233 µs / 343 µs |
| Longest allowed line (512 characters) | about 60 µs | — |
| Throughput, one core | about 50,000 lines per second | about 12,000 lines per second |
| Database queries, network calls, model calls | 0 | 0 |
| Lexicon size | 117 KB of JSON (238 entities, 2,975 names, 1,539 terms, 34 rules, 124 prefixes) | same files |

Cost per classification is CPU time only. Because coverage rises from about 40% to about 86% on the
held-out set, far fewer lines are left for a model: the share of lines a model tier would be asked about
falls from roughly 60% to roughly 13%. That is an estimate from synthetic data, not a measured saving.

## What these figures do not show

- **Real-world accuracy.** The sets are synthetic and written by language models, which know the same
  famous brands the lexicon knows. Real statements have more local businesses, more truncation and more
  issuer-specific formats; expect lower coverage and somewhat lower precision. The right next measurement
  is on consented real data (handoff, follow-up 5).
- **Label truth.** Labels follow one guide; the two independent authors disagreed with the guide's author
  on a handful of policies (listed above and in the held-out author's notes).
- **Calibration.** See above.
- **Statistical confidence.** With 480 cases a 2.7% error rate is 13 cases; the 95% interval is roughly 1.5% to 4.5%.

## L4, MOCKED model (ADR-008 follow-up E4)

Every figure here is **MOCKED**: no model, network, paid call or real data. The corpora are synthetic and the
"model" is a function of the gold label, so these are bounds and sensitivities, not predictions for a live model.
Run on the development and validation sets only; held-out was not run. Raw output: `results/l4-mocked-dev.json`,
`results/l4-mocked-validation.json`. Command (the bundle is built straight with the client's esbuild, not through
`run.sh`, which rewrites the corpus): `run.ts --set dev|validation --system l4 --by-language --json ...`.
Policy port: `l4.ts` (parity with `Finance::Nlp::Escalation` through `fixtures/nlp-l4/l4-escalation-cases.json`,
46 cases, replayed in Ruby and in `clients/universal/test/nlpL4.test.ts`). Mocks and metrics: `l4sim.ts`.

How it works: the base system is `v2` (the shipped hybrid). A line is sent only when `v2` left it Uncategorized and
the escalation policy lets it through. The mock then answers, and the answer passes the same checks as
`L4Adapter.validate` (category must be allowed and not a transfer, income only for money in, and within the engine's
candidates or their subtrees when the engine had any). Mocks are seeded by an FNV hash of the case id:
`oracle` answers the gold key (abstains when gold is null); `s1sim` answers gold with probability 0.6 (`--l4-answer-rate`),
otherwise abstains; `noisy` answers a wrong category with probability 0.1 (`--l4-error-rate`), otherwise gold;
`adversarial` always answers a wrong category and ignores the candidates (shows what the restriction blocks);
`adversarial-inside` always answers a wrong category inside the candidates when one exists (worst case against the
restriction; an addition to the spec). "Recovered" = cases `v2` left open that now score exact or accepted; "wrong
proposals" = L4 rows that score wrong or false positive.

Base (`v2`, no L4): dev 459 cases, 27 left open (accuracy 99.6%, error 0.2%, recall 99.8%); validation 360 cases, 55 left
open (accuracy 96.1%, error 2.5%, recall 97.4%). The dev corpus has 459 cases here (the working tree held uncommitted
corpus additions when this was run at 3578e554), not the 429 of the original table; it is also the set the lexicon was
tuned on, so it has little left to recover.

Never-escalate violations (decided, accounting movement, instruction text, money in without refund wording): **0** in
every run, on both sets.

| Set | System (MOCKED) | Sent | Proposals | Recovered | Abstention reduction (of all / of gold) | Wrong proposals | Wrong-proposal risk (of all / of sent) | Rejections | Error rate after |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| dev | v2 (no L4) | 0 | 0 | 0 | 0 | 0 | 0 | - | 0.2% |
| dev | v2+l4-oracle | 16 (3.5%) | 1 | 1 | 0.2% / 0.2% | 0 | 0.0% / 0.0% | abstained 15 | 0.2% |
| dev | v2+l4-s1sim | 16 (3.5%) | 1 | 1 | 0.2% / 0.2% | 0 | 0.0% / 0.0% | abstained 15 | 0.2% |
| dev | v2+l4-noisy | 16 (3.5%) | 2 | 1 | 0.2% / 0.2% | 1 | 0.2% / 6.3% | abstained 14 | 0.4% |
| dev | v2+l4-adversarial | 16 (3.5%) | 12 | 0 | 0 | 12 | 2.6% / 75.0% | outside_candidates 4 | 2.8% |
| dev | v2+l4-adversarial-inside | 16 (3.5%) | 15 | 0 | 0 | 15 | 3.3% / 93.8% | outside_candidates 1 | 3.5% |
| validation | v2 (no L4) | 0 | 0 | 0 | 0 | 0 | 0 | - | 2.5% |
| validation | v2+l4-oracle | 49 (13.6%) | 4 | 4 | 1.1% / 1.3% | 0 | 0.0% / 0.0% | abstained 44, outside_candidates 1 | 2.5% |
| validation | v2+l4-s1sim | 49 (13.6%) | 3 | 3 | 0.8% / 1.0% | 0 | 0.0% / 0.0% | abstained 46 | 2.5% |
| validation | v2+l4-noisy | 49 (13.6%) | 6 | 4 | 1.1% / 1.3% | 2 | 0.6% / 4.1% | abstained 42, outside_candidates 1 | 3.1% |
| validation | v2+l4-adversarial | 49 (13.6%) | 39 | 0 | 0 | 39 | 10.8% / 79.6% | outside_candidates 10 | 13.3% |
| validation | v2+l4-adversarial-inside | 49 (13.6%) | 47 | 0 | 0 | 47 | 13.1% / 95.9% | outside_candidates 2 | 15.6% |

Escalation rate by reason (identical for every mock) and language, counts of lines sent:

| Set | Language (cases) | Sent | By reason |
| --- | --- | --- | --- |
| dev | latin (367) | 14 | unknown_merchant 11, low_confidence 2, ambiguous_merchant 1 |
| dev | zh (47) | 2 | ambiguous_merchant 2 |
| dev | zh-Hans (43), zh-Hant (1), und (1) | 0 | - |
| validation | latin (259) | 36 | unknown_merchant 33, ambiguous_merchant 2, low_confidence 1 |
| validation | zh (40) | 9 | unknown_international_merchant 4, low_confidence 2, ambiguous_merchant 2, approximate_merchant 1 |
| validation | zh-Hans (52) | 4 | unknown_international_merchant 1, ambiguous_merchant 1, conflicting_evidence 1, approximate_merchant 1 |
| validation | ja (5), zh-Hant (3), und (1) | 0 | - |

Per reason, all languages (sent, of all cases): dev unknown_merchant 11 (2.4%), ambiguous_merchant 3 (0.7%),
low_confidence 2 (0.4%); validation unknown_merchant 33 (9.2%), unknown_international_merchant 5 (1.4%),
ambiguous_merchant 5 (1.4%), low_confidence 3 (0.8%), approximate_merchant 2 (0.6%), conflicting_evidence 1 (0.3%).
`unrecognized` never fired. Distinct merchants sent: 16 (dev) and 49 (validation), one request each (limit 150).

What this says, and does not:

- L4 sends 3.5% (dev) and 13.6% (validation) of lines. Most are unknown businesses whose gold label is "no category",
  so even a perfect model abstains on them (abstained 44 of 49 on validation). The most a perfect model recovers is
  1.3% of the labelled lines on validation (4 lines) and 0.2% on dev (1 line): the engine already files nearly
  everything the labels make decidable, so there is little abstention for L4 to remove on these sets. A
  mock that answers gold can only recover what the labels can name; real unknowns may be recoverable by a real model
  in ways these labels cannot show, and nothing here measures that.
- The candidate restriction costs little and protects much: it rejected 1 correct oracle answer on validation (the
  gold key was outside the engine's candidates), and it blocked 10 of 49 unconstrained wrong answers. An adversary
  that stays inside the candidates is not blocked beyond that (47 of 49 accepted); the engine's candidates only
  bound the damage where the engine had any evidence (restricting reasons are 11 of 49 sent on validation).
  Unknown merchants, 38 of the 49, are unrestricted by design (A7), so a wrong model there is exposed fully.
- A 10% error mock adds 0.2% (dev) and 0.6% (validation) of cases as wrong proposals while recovering 1.3% of
  gold-labelled lines; proposals are previews a person accepts, not automatic writes.
- The mocks answer from the gold label, the sets are synthetic and small (a single line moves a figure by 0.2 to 0.3
  points), and the policy was tuned with the same engine. Do not quote these as a live-model result. Held-out was not run.

## Regional evaluation sets (workstream F, D7), synthetic

Campaign claude-852f5f73, written and measured 2026-12-08 by `claude-852f5f73-regional`, an evaluator that did not
edit the lexicon or engine and did not read `heldout.jsonl` or the lexicon contents. Every case has provenance
"synthetic, written by claude-852f5f73-regional from public naming conventions", a `region`, and a gold key from the
default taxonomy. No real bank data; no native-speaker review is claimed (Chinese, Japanese, Korean and European
lines are written from public naming conventions and may contain unnatural phrasing). Labels were not adjusted to
the engine's answers.

| Set | Cases | Files | Role |
| --- | --- | --- | --- |
| `regional-dev` | 285 | `corpus/regional/regional-dev.src.txt`, `.jsonl` | Inspectable. Use it for error analysis. |
| `regional-heldout` | 296 | `corpus/regional/regional-heldout.src.txt`, `.jsonl` | SEALED. Aggregate figures only. |

Regions (dev / held-out): US 34/33, CN 26/31, HK+Macau 27/24, Taiwan 24/27, Japan 28/26, Korea 27/27, UK 27/27,
Europe (DE/FR/NL/ES/IT) 31/33, payment processors (Stripe, PayPal, Square, Adyen, Alipay, WeChat Pay) 32/36,
bank description styles 29/32. Each set includes aliases, abbreviations, OCR misspellings, transliteration, mixed
script lines, ambiguous brands and collision traps (WICKER/WICKES, PUBLIC STORAGE, 北京东路, SHELL SEAFOOD).

### Sealing rule (same as `heldout.jsonl`)

Anyone who edits the lexicon, the engine or any `packages/finance-core/{schema,src}/nlp` file must never open
`regional-heldout.src.txt` or `regional-heldout.jsonl`, and must not look at per-case output for it. Only aggregate
figures (`run.sh --set regional-heldout`) may be used. The runner refuses `--errors`, `--merchants` and `--missed`
on it. Edits to the sealed files are made only by the independent evaluator, and any edit changes the hashes below
(record the new ones here with the reason). Held-out lines are not copies of dev lines (checked: no shared
description).

| File | sha256 |
| --- | --- |
| `corpus/regional/regional-heldout.jsonl` | `d6eac25d6bc2ded952a265e5349180ee9892806ae647cc68baaf1077fcdcd051` |
| `corpus/regional/regional-heldout.src.txt` | `8c7b9fc9395de2664b0cd98b3f08f8a62551dfce7c9c8570f88e20181915be34` |
| `corpus/regional/regional-dev.jsonl` (for reference) | `d6cfe307ca77c09a41d87b841e4a237aa710ffa35d425545562f5caebb1b2230` |

Reproduce: `tools/nlp-bench/run.sh --set regional-dev` or `--set regional-heldout` (adds a per-region table: accuracy,
wrong-auto = error rate, abstention = 1 - coverage). Raw output: `results/regional-dev.json`, `results/regional-heldout.json`.
The shipped categorizer (`v2`) figures, lexicon 2026.12.1, measured once on each set:

| Region | dev n | dev acc | dev wrong-auto | dev abstain | held-out n | held-out acc | held-out wrong-auto | held-out abstain |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| US | 34 | 88.2% | 5.9% | 11.8% | 33 | 90.9% | 3.0% | 6.1% |
| CN | 26 | 96.2% | 0.0% | 11.5% | 31 | 100% | 0.0% | 0.0% |
| HK/Macau | 27 | 85.2% | 3.7% | 14.8% | 24 | 70.8% | 4.2% | 29.2% |
| Taiwan | 24 | 91.7% | 0.0% | 16.7% | 27 | 88.9% | 0.0% | 18.5% |
| Japan | 28 | 89.3% | 3.6% | 10.7% | 26 | 76.9% | 3.8% | 19.2% |
| Korea | 27 | 92.6% | 0.0% | 18.5% | 27 | 85.2% | 0.0% | 14.8% |
| UK | 27 | 77.8% | 18.5% | 7.4% | 27 | 63.0% | 22.2% | 18.5% |
| Europe | 31 | 87.1% | 9.7% | 6.5% | 33 | 87.9% | 0.0% | 12.1% |
| Processors | 32 | 90.6% | 3.1% | 21.9% | 36 | 83.3% | 2.8% | 25.0% |
| Bank styles | 29 | 96.6% | 0.0% | 6.9% | 32 | 100% | 0.0% | 3.1% |
| **All** | 285 | **89.5%** | 4.6% | 12.6% | 296 | **85.5%** | 3.4% | 14.2% |

For comparison, the pre-campaign keyword baseline scores 30.5% (dev) and 25.0% (held-out) accuracy. These are
synthetic figures on small sets (one case moves a region by 3 to 4 points); do not quote them as accuracy on real
statements. The UK row is the weakest and is the only one with double-digit wrong-auto on both sets.

### Lexicon 2026.12.11: causes fixed from the regional-dev error analysis (claude-852f5f73-lex2)

Changes are classes of cause, not individual lines (tests: `packages/finance-core/test/nlp/regionalLessons.test.ts`):

- Dual-line merchants: `tesco/sainsburys/asda/morrisons pfs` are fuel; `boots uk`, `boots the chemist`, `boots opticians`
  are pharmacy (bare `boots` stays weak); drugstores (dm, Rossmann, Mueller, Budni, Kruidvat, Etos, Trekpleister,
  Superdrug) moved out of groceries and general retail into one `drugstore.eu` entity (personal care).
- ISPs filed as mobile: Virgin Media, Ziggo, BT/Sky Broadband, Telenet, Kabel Deutschland, Unitymedia, PCCW and HKT now
  resolve to internet (mobile and generic utilities stay as alternatives).
- A legal form read as a descriptive word: bare `spa` is now a weak term (`day spa`, `nail spa`, `spa day`, `spa treatment`,
  `spa & wellness` stay strong), so `TRENITALIA SPA` is transit. Cost: a line like `BLUE LOTUS SPA` with no other
  evidence is suggested (0.5), not filed automatically.
- Exact-only names (`x`): `wickes` (builders merchant) is exact-only, so `WICKER PARK TAVERN` is not Wickes by edit distance.
- Card debits and ATM in non-English statements: `カード引落`, `カード ご利用代金`, `信用卡費`, `카드대금`, Korean issuer plus
  `결제`; `atm 出金`, `현금인출`, `atm 출금`. These rules outrank the issuer's retail brand (`楽天カード 引落` was Shopping).
- Fee reversals: new rule `fee.reversal` (money in, `service charge refunded`, `fee refund`, `fee waiver`, `手续费退还`)
  files bank fees (the label for this class), instead of leaving the line to the income fallback.
- Gaps: MPF contributions (Hong Kong pension, investment transfer), Octopus and EasyCard top-up spellings, Macau casino
  resorts (`travel`), Japanese couriers, Italian Coop chapters, Spirit Airlines abbreviation, `etsyinc`, builders merchants,
  `donut`/`doughnut` as terms, `drogerie`/`droguerie`/`drogisterij` as personal-care terms.

Labels left alone (the engine's answer is defensible, not bent to the label): Wicker Park Tavern (a tavern is filed as
alcohol/bar, label restaurants); Spirit Halloween (shopping.hobbies, label shopping); Greggs (food.coffee, label food);
Costa Rica Tours (travel.activities, label travel; "Costa" is still read as a brand word before "Tours"); Venmo CASHOUT
(transfer, label none); Public Storage (not resolved, label housing); 大众点评 团购券 (merchant known, category open,
label food). dev `d0575` "BOOTS UK 1182 LEEDS" is labelled `health` with accept `health, shopping`; the engine now
answers `health.pharmacy`, which is correct but is not in that accept list (dev 99.7% to 99.5% accuracy, wrong 1 to 2);
the label was not edited.

Shipped categorizer (`v2`), before 2026.12.10 and after 2026.12.11 (synthetic; regional-dev is now partly in-sample for
these fixes, so its gain is not a generalization figure):

| Set | Accuracy | Precision | Recall | Wrong category |
| --- | --- | --- | --- | --- |
| dev (603 cases) | 99.7% to 99.5% | 99.8% to 99.7% | 99.8% to 99.7% | 0.2% to 0.3% |
| validation (360) | 96.1% to 96.1% | 97.0% to 97.0% | 97.4% to 97.4% | 2.5% to 2.5% |
| regional-dev (285) | 89.5% to 97.5% | 94.8% to 98.1% | 89.1% to 97.7% | 4.6% to 1.8% |

Sealed `regional-heldout` (296 cases), run once after commit 0b5a5c40 (lexicon 2026.12.11), aggregate only, post-change
measurement (synthetic; the lexicon author did not read this set): accuracy 85.5% to **86.8%**, precision 96.1%,
recall 87.0%, wrong category 3.4% (unchanged). By region (acc, wrong-auto): US 90.9/3.0, CN 100/0.0, HK/Macau 75.0/4.2
(was 70.8), Taiwan 88.9/0.0, Japan 80.8/3.8 (was 76.9), Korea 88.9/0.0 (was 85.2), UK 66.7/22.2 (was 63.0/22.2),
Europe 87.9/0.0, Processors 83.3/2.8, Bank 100/0.0. The held-out gain (1.3 points) is much smaller than the dev gain
(8 points): most of the dev gain is in-sample. UK wrong-auto is unchanged and remains the open weakness.
