# Credit economics

Run the adjacent standard-library scenario model with python3 economy_scenarios.py under empty stdin, or provide a JSON array matching its inputs. The examples assume a zero opening balance. They contain illustrative assumptions, no observed redemption behavior or commercial tariff.

| Scenario | Submitted / validated | Issued / redeemed / outstanding units | Review minutes per validation |
|---|---:|---:|---:|
| Structured pilot | 100 / 20 | 600 / 150 / 450 | 6 |
| Review bottleneck | 240 / 12 | 360 / 60 / 300 | 20 |
| Higher redemption | 100 / 20 | 600 / 480 / 120 | 6 |

The high-redemption scenario assumes 90,000 provider cost micros for 15 successful tasks. Its implied 6,000 micros per success is a sensitivity input, not a measured model price. S0 avoids provider billing; S1 decision and S2/S3 generation costs require the actual tier/model and metering unit. Use Ai::UsageMeter settled events, include unsuccessful metered attempts in the numerator, and count verified successful tasks only once. Report estimates and provider-reported actual cost separately. Cost fields from responses do not prove invoice reconciliation; this repository has no verified invoice feed. Keep reviewer minutes distinct from provider cost until a labor-cost assumption is approved.

A flat participation payment is easy to explain and easy to farm. A novelty bonus reduces duplicates but penalizes independent useful corroboration. Prefer a small base for a validated useful contribution, with distinct reviewable bonuses for reproducibility and verified downstream use. Cap issuance per contributor and reviewer risk cohort; publish the potential quote before submission. Model unlimited versus expiring grants as separate scenarios. Do not translate outstanding units to money without an approved redemption model. Initial weights, caps and commercial activation require owner review.

## Policy sensitivity within one cohort and window

These three scenarios hold the cohort fixed at 100 submissions, 20 initially validated, two later judged invalid, 150 redeemed units and zero opening balance. The cap applies to this single cohort in this single issuance window. The expiry input is the unredeemed quantity from grants due at the observation date. Grant-level scheduling requires the separate wallet replay model.

| Illustrative policy | Issued | Withheld by cap | Redeemed | Expired | Outstanding |
|---|---:|---:|---:|---:|---:|
| No cap or expiry | 600 | 0 | 150 | 0 | 450 |
| Issuance cap of 420 | 420 | 180 | 150 | 0 | 270 |
| Same cap, 120 units due to expire | 420 | 180 | 150 | 120 | 150 |

All three assume 120,000 reviewer cost micros and 90,000 external processing cost micros. The processing assumptions by tier are S0 0, S1 10,000, S2 50,000 and S3 30,000. Combined cost divided by 18 useful validations is 11,666.667 micros. If all 20 validations were useful at the same spend, it would be 10,500 micros. The two invalid validations measure quality loss by count. Quantifying units redeemed by abusive contributors requires attribution to individual grants. A cap reduces outstanding units in these examples without changing reviewer hours or external spend.

Unknown provider or reviewer cost stays null in the combined metric. An unknown or zero success denominator produces no cost-per-success estimate. Individual policy assumptions can be supplied as JSON via stdin. Run the adjacent standard-library tests to check conservation and rejected inputs. These parameters belong to the research simulator. D02 and D04 retain the commercial and reward-policy decisions.
