# Billie Credits System

## Program and operating boundaries

Base is BAIE Development build 935. The product owner authorized implementation in Development. Credit units are integers. Existing Ai::UsageMeter, Ai::PricingRegistry, Ai::Billing and Ai::Subscription account for managed model usage and are integration inputs. User-facing prices and provider costs require separate ledgers and policies. Payments, real purchases, commercial expiry and paid inference are disabled for this work.

| Phase | State | Work packages and verification |
|---|---|---|
| 30 Wallet and ledger | Blocked on schema ownership for persistence | Wallet lock; immutable grant-level postings; owner-scoped idempotency; pending, available and reserved balances; replay and reconcile. Verify concurrent writers. |
| 31 Issuance and expiry | Missing | Record source and grant restrictions, choose eligible grants in a stable priority order, handle expiration with existing holds. No commercial expiry enabled. |
| 32 Reward policy | In progress | Version the quality-based credit schedule; show potential amounts and re-score only verified evidence; bind approval and issuance to one contribution. |
| 33 Metering and pricing | Partial | Existing provider cost events are authoritative for provider costs. Implement independent feature tariffs and their provenance. |
| 34 Reservations | Missing | Atomic estimate/hold, partial settlement, release of unused units, failed-task release, expiry, reversal and idempotent reconciliation. |
| 35 Entitlements | Partial | Existing Ai::Entitlements and subscription records. Add allocation period keys and grant contract for future billing adapters. |
| 36 Credit Center | Missing | Settings balances, grant sources, histories, Earn Credits and unactivated Get Credits; authorized Insight entry point. |
| 37 Answer & Earn | Partial | Insight already accepts ratings. Select questions from validated failure context, preview diagnostics, price eligible activities, submit without a required explanation, show pending status. |
| 38 Fraud and administration | Missing | Content-free duplicate key, validation, daily caps, rate limiting, developer-only review, immutable audit trail. |
| 39 Analytics | Missing | Derive issuance, spend, outstanding units and costs from posted events; simulate versioned hypothetical schedules without mutating wallets. |
| 40 Integration | Blocked on dependencies | Verify user → feedback → governance → issuance → spend → reconciliation, user isolation, revocation and client compatibility. Production hold. |

The existing coordinator denied the db/schema.rb claim while a receivables engineer owns it. Repository policy also requires that claim before adding a migration. Independent policy, contracts, simulation, and validation work can proceed. A profile counter cannot provide the required accounting guarantees.

## Founding Member eligibility

The authoritative membership designation is the existing audited Community::Honor grant. A Founding Patron designation alone cannot earn contribution credits. Eligibility is checked from current database state. The transaction helper locks the active membership row while a rewarded operation runs. General feedback, wallets, other grant sources and previously earned credits are independent. An authenticated, owner-scoped command diagnostic preview is available without membership. The separate reward quote requires membership, returns potential integer units, and creates no credit posting. The Settings membership section uses the same entitlement. Submission, validation, credit issuance, per-decision audit and the dashboard's balance/history views still depend on durable contribution and wallet storage.

The tested billie-credits/1 simulator replays one wallet's synthetic grant-level entries, checks integer bounds, rejects conflicting idempotency keys and overspending, releases unused reservations at settlement, and supports failed-task release and full charge reversal. It performs no database writes. An example grant of 100, reserve of 50 and settlement of 20 reconciled to 80 available, zero reserved and 20 consumed. Database-level locking, durable postings and concurrent reconciliation remain outstanding. Membership and ordinary feedback HTTP checks passed in a 29-test run with 321 assertions.

The existing offline ledger rejects floating-point replays of previously accepted integer grants and settlements, including zero-unit settlement. Rebuilding the synthetic ledger from its immutable entries preserves all balances. The regression is included in the 41-test local acceptance run (287 assertions). No wallet migration, issuance or commercial policy was activated.

Multi-grant simulation now projects an explicitly allocated batch as one independent result. In the synthetic two-grant case, reserving 70 of 120 units left 50 available. Settling 59 returned 11 to availability. Full reversal restored 120 available. Failure on the second settlement left the original projection, entries and holds intact. Retrying the same batch produced no duplicate postings. Allocation policy, durable transaction locking, issuance and paid redemption remain open.
