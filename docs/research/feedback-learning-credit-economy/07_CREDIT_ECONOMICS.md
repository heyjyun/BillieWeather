# Credit economics

Run the adjacent standard-library scenario model with python3 economy_scenarios.py under empty stdin, or provide a JSON array matching its inputs. The examples assume a zero opening balance. They contain illustrative assumptions, no observed redemption behavior or commercial tariff.

| Scenario | Submitted / validated | Issued / redeemed / outstanding units | Review minutes per validation |
|---|---:|---:|---:|
| Structured pilot | 100 / 20 | 600 / 150 / 450 | 6 |
| Review bottleneck | 240 / 12 | 360 / 60 / 300 | 20 |
| Higher redemption | 100 / 20 | 600 / 480 / 120 | 6 |

The high-redemption scenario assumes 90,000 provider cost micros for 15 successful tasks. Its implied 6,000 micros per success is a sensitivity input, not a measured model price. S0 avoids provider billing; S1 decision and S2/S3 generation costs require the actual tier/model and metering unit. Use Ai::UsageMeter settled events, include unsuccessful metered attempts in the numerator, and count verified successful tasks only once. Report estimates and provider-reported actual cost separately. Cost fields from responses do not prove invoice reconciliation; this repository has no verified invoice feed. Keep reviewer minutes distinct from provider cost until a labor-cost assumption is approved.

A flat participation payment is easy to explain and easy to farm. A novelty bonus reduces duplicates but penalizes independent useful corroboration. Prefer a small base for a validated useful contribution, with distinct reviewable bonuses for reproducibility and verified downstream use. Cap issuance per contributor and reviewer risk cohort; publish the potential quote before submission. Model unlimited versus expiring grants as separate scenarios. Do not translate outstanding units to money without an approved redemption model. Initial weights, caps and commercial activation require owner review.
