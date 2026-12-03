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
