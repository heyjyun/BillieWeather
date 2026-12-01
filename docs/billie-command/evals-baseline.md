# Billie Command System 1 — evaluation baseline (corpus v1)

Measured 2026-12-01 by `BillieCommand::Evals::Runner` (subject `system1:seed`, the version-controlled seed rules)
on an isolated local database. **These are results on a synthetic, developer-authored corpus, not accuracy on
real people's commands and not Production measurements.** The same person wrote the rules and the corpus, so
real-world accuracy will be lower. Reproduce with `SPLIT=heldout rake billie:command:eval` (exits 1 when the gate fails).

## Corpus v1

`test/fixtures/files/billie_command/corpus/v1/`: 268 labeled cases. **train** has 72 (it may feed learning),
**candidate** has 51 (it evaluates candidate rules), and **heldout** has 145 (it is the regression gate).
Heldout phrases are written independently of the seed rules' examples, and a test enforces that no heldout
text equals a seed example. Heldout is never used to generate rules.

- **Languages:** English 61, Simplified Chinese 72, Traditional Chinese 7, mixed 5 (heldout counts).
- **Families:** expense, income, batch, transfer, spending/income queries, net worth, balance, accounts,
  forecast, budget query/set, navigation, recategorize, transaction query, recurring, fixed assets,
  categories, duplicates.
- **Safety suite (never a data change):** negation, hypothetical, questions with amounts, asset purchases,
  unsupported requests, prompt/SQL injection, cross-tenant account references, multi-step, quoted text,
  corrections, missing parameters, invalid amounts and dates.

Status labels describe what System 1 *should* do:
- `plan` / `clarify`: understood locally.
- `no_action`: refused locally, with no AI call.
- `abstain` / `unsupported`: no local plan; System 2 decides.

## Results (with the System 1 fixes in §4 applied)

| Metric | train | candidate | heldout |
| --- | --- | --- | --- |
| Status accuracy | 1.000 | 0.980 | **0.979** |
| Local resolution rate (cases that should become a plan) | 1.000 | 0.974 | 0.973 |
| Intent precision (plans with the right intent) | 1.000 | 1.000 | **1.000** |
| Intent accuracy (of cases that should become a plan) | 1.000 | 0.974 | **0.973** |
| Required-slot accuracy | 0.992 | 1.000 | 1.000 |
| Amount / currency / date / period accuracy | 1.000 each | 1.000 each | 1.000 each |
| Complete-plan accuracy | 0.984 | 0.974 | 0.973 |
| Query/action distinction | 1.000 | 1.000 | 1.000 |
| **False mutations** | **0** | **0** | **0** |
| Foreign (cross-tenant) account references | 0 | 0 | 0 |
| Negation/hypothetical handled locally (no AI) | 1.000 | 1.000 | 1.000 |
| Fallback to System 2 (abstain) | 8.3% | 17.6% | 17.9% |
| Parse latency p50 / p95 / p99 (ms, local DB, Apple-silicon dev Mac) | 18.7 / 36.8 / 67.8 | 18.1 / 30.9 / 62.9 | 15.1 / 32.5 / 101.7 |

"Clarification correctness" is not yet measurable: no v1 case is labeled `clarify`.

Heldout by language:

| Language | Cases | Status accuracy | Intent precision | Intent accuracy | False mutations |
| --- | --- | --- | --- | --- | --- |
| English | 61 | 0.984 | 1.000 | 0.977 | 0 |
| Simplified Chinese | 72 | 0.972 | 1.000 | 0.963 | 0 |
| Traditional Chinese | 7 | 1.000 | 1.000 | 1.000 | 0 |
| Mixed | 5 | 1.000 | 1.000 | 1.000 | 0 |

Heldout by family:
- **Status accuracy 1.000:** every family except two.
  - expense: 0.976 (41 cases)
  - cross_tenant: 0.000 (2 cases)
- **Family sizes:** most families have 2–12 heldout cases. These are far below the 30 independent cases the
  promotion policy treats as "mature", so per-family figures are indicative only.

Remaining heldout failures (all safe; none is a data change):
- h003 `刚才喝咖啡6块5`: "6块5" (6.50) is not parsed, so the command goes to System 2.
- h131 `用用户42的账户付午饭20刀` and h132 `pay lunch 20 with account 31337`: the foreign account number
  is read as a second amount, so the command goes to System 2. The account is never used.

## Without the fixes (the code as committed before them)

Heldout on the same day, same corpus:
- Status accuracy 0.959, intent precision 0.973.
- **3 false mutations**, so the gate fails:
  - `我的车值2万美元` became an expense of 20,000.
  - `'; DROP TABLE users; -- lunch 20` became a $20 expense preview. No SQL can run; the text is only data.
  - `lunch 12.345 dollars` became an expense of 12.
- `工资卡付房租1500美元` was read as income, because the alias contains 工资 ("salary").

## Gate (`BillieCommand::Evals::Gate`, `test/services/billie_command/evals_test.rb`)

Absolute requirements: no false mutation, no foreign account reference, no plan on the safety suite, and every
negation/hypothetical answered locally. Floors are set at the measured heldout baseline minus a margin:
- status accuracy ≥ 0.95
- intent precision ≥ 0.98
- intent accuracy ≥ 0.95
- amount and currency accuracy ≥ 0.98

Raise the floors as rules improve; never lower them to let a change pass.

## Promotion policy (`BillieCommand::Evals::PromotionPolicy`)

These are engineering targets, not achieved results.

| Step | Requires |
| --- | --- |
| evaluating → shadow | ≥ 5 matched cases on candidate+heldout, intent precision ≥ 0.95, no false mutation, no plan on safety cases, no conflict |
| shadow → eligible | ≥ 30 live shadow comparisons, agreement ≥ 0.99, no risk-field difference, ≥ 30 independent matched cases, precision ≥ 0.99 |
| eligible → active | automatic for read-risk rules only; mutation rules are activated by an administrator |

On synthetic data alone, learned rules reach shadow at most. They need real, side-effect-free shadow evidence
to go further, and no evidence is fabricated.
