# ADR-003 — Scores are evidence strengths, not probabilities

Status: accepted (2026-12-08, campaign BW-F12).

## Decision

Every classification carries a `score` between 0 and 1 and a `band` (high, medium, low, none). The score
says which kind of evidence decided, on a fixed scale. It is not a probability, and nothing in the product
may show it as one ("95% sure").

| Evidence | Score |
| --- | --- |
| A person's own entry | 1.0 |
| An accounting movement recognized from its wording | the rule's score in `semantics.json` (0.7 to 0.95) |
| A business named at the start of the merchant text | 0.95 |
| A business named further into the line | 0.85 |
| A business written without spaces | 0.9 |
| A business recognized after undoing OCR confusions | 0.85 |
| An ordinary word that is also a brand, at the start | 0.75 |
| A business one edit away / two edits away | 0.72 / 0.6 |
| A Chinese name with one misread character, four characters or more / three | 0.72 / 0.6 |
| One descriptive term, unknown business | 0.8 |
| Several terms in one root category / disagreeing with a majority / disagreeing | 0.75 / 0.7 / 0.6 |
| A brand word followed by a different trade | at most 0.75 |
| A payment processor that serves one trade (Toast) | 0.75 |
| Only a weak term | 0.5 |

Thresholds live in `schema/nlp/manifest.json`: at 0.7 and above the category is filed (`key`); from 0.4 it is
offered as a suggestion (`suggestion`) and never filed; below that there is no answer. Bands: high from 0.9,
medium from 0.7, low from 0.4.

## Why not probabilities

A probability needs a labelled sample of real transactions to calibrate against, and the campaign may not
use real statements. The benchmark sets are synthetic: they show whether the ordering is sound, not what
fraction of real lines at 0.8 are right. Publishing a calibrated-looking percentage from synthetic data
would be an invented number.

## What is measured instead

`tools/nlp-bench` reports, per score range, how many answers were right (the reliability table) and how
accuracy changes as the threshold moves (the coverage curve). On the validation set the ranges at 0.8 and
above were right 98% to 100% of the time, and the range 0.7 to 0.8 about 75%: the order holds, and the
lowest filing range is visibly weaker. That range is where the apply threshold should be raised first if
real-world precision disappoints; it costs coverage of lines decided by weak brand names, disagreeing terms
and one-trade processors.

## Consequences

- Consumers compare scores with the thresholds or read the band; they do not multiply, average or display them.
- A calibration against real, consented data is future work and would add a separate field, not reinterpret this one.
