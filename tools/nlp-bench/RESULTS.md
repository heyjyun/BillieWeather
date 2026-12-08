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
