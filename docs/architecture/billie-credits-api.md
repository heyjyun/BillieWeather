# Billie Credits API (contracts `billie-credits/1`, `reward-claim/1`)

Owner: lane `credits` (claude-4f5bc6f7-credits). Phases 30–36 and 38–40 of the Billie Credits System
(docs/progress/BILLIE_CREDITS_SYSTEM.md, docs/research/feedback-learning-credit-economy/06 and 09).

## Owner decisions applied

- **D01**: Feedback & Rewards is approved for Production. The feature flag
  `BILLIE_FEATURE_BILLIE_CREDITS` (on in development/test, off in Production until set to `1`) is safe to
  turn on: contribution rewards are gated by the server-enforced Founding Member entitlement and admin
  actions by the developer role (`User#developer?`: `finance_owner_uid` listed in `BILLIE_ADMIN_OWNER_IDS`).
- **D02**: wallet, grants, reservations, settlement, refunds/reversals, adjustments, history, idempotency,
  reconciliation, audit, configurable pricing and expiry are implemented. **Earned contribution credits never
  expire by default** (expiry is disabled and `days_by_source.contribution` is `null`). There are no hardcoded
  prices and no money conversion rate. Real-money purchase and charging stay disabled: `BillieCredits::Purchases`
  is a contract stub, and the ledger policy validator refuses to make `purchased` issuable.
- **D04**: reward amounts, caps, limits, eligibility, duplicate handling, quality adjustment range and the
  settlement mode (automated vs manual review) are developer-configurable in `/supportadmin/credits/policies`.
  Each save is validated, becomes a new immutable version (`contributions/2`, `contributions/3`, ...) and is
  audited. The seed values in `config/billie_credits/rewards.v1.json` are **PROVISIONAL**. No migration seeds
  grants or policies.

## Service entry point for the feedback / Answer & Earn intake

```ruby
claim = BillieCredits::RewardClaims.submit!(
  user:,                       # the signed-in submitter (never a client-supplied user id)
  contribution_ref:,           # your stable id for the contribution, /\A[A-Za-z0-9:_.\-]{1,120}\z/, e.g. "feedback_report:<uuid>"
  activities:,                 # Array of activity keys from the reward policy in force (see below), at most limits.max_activities_per_claim
  policy_version:,             # BillieCredits::RewardPolicy.version at the time you showed the potential reward
  contribution_type: "answer_and_earn", # report_issue | answer_and_earn | correct_and_earn | contribute_and_earn
  content_digest: nil          # optional SHA-256 hex of normalized content, for duplicate detection; never the content
)
# => BillieCredits::RewardClaim (status "pending", or "issued" when automated settlement applied)
```

Showing a potential reward before submission (no claim, no credits):
`BillieCredits::RewardPolicy.quote(user:, activities:)` returns `{version:, items: {activity => units}, potential:}`
and raises `Community::MembershipEntitlements::Ineligible` for non-members. `BillieCredits::RewardPolicy.activities`
is the current activity → units map; `Community::MembershipEntitlements.contribution_rewards?(user)` says
whether to show the Founding Member invitation at all.

Rules the intake must follow:

- Accept ordinary feedback first, in its own transaction. Then call `submit!` only if the person opted in and
  is eligible. `submit!` raising must never fail or roll back the feedback itself.
- Feedback, reports and corrections never consume credits (`Policy.free_feature?`; reservations for those
  features are refused).
- Idempotent per `(user, contribution_type, contribution_ref)`: the same activities return the existing claim.

Errors (all subclasses of `BillieCredits::Errors::Base`, `#code` is the stable id):

| Error | code | Meaning |
|---|---|---|
| `Errors::Ineligible` | `ineligible` | No active Founding Member grant (or rewards switched off). Audited as denied. |
| `Errors::PolicyMismatch` | `policy_mismatch` | `policy_version` is stale: re-quote and show the new amount. |
| `Errors::Conflict` | `conflict` | Same contribution_ref submitted with different activities. |
| `Errors::Duplicate` | `duplicate` | Same content_digest within `limits.duplicate_window_days` and `duplicates.handling = "reject"` (with `"review"` the claim is accepted and flagged `duplicate`). |
| `Errors::RateLimited` | `rate_limited` | `limits.submissions_per_hour` / `submissions_per_day` reached. |
| `Errors::Invalid` | `invalid` | Malformed ref, unknown activity, too many activities. |
| `Errors::Disabled` | `disabled` | Feature flag off. |

Claim lifecycle: `pending → validated → issued`, `pending|validated → rejected`, `issued → reversed`.
Eligibility is rechecked from current database state, under the membership grant's row lock, at submission,
validation and issuance; each decision records the grant id it saw. If membership ends, issued credits are
kept (`membership_change.issued_credits = "preserve"`); open claims are held (`"hold"`: they cannot be validated
or issued until membership returns) or rejected (`"reject"`). Only `RewardClaims.issue!` creates
`contribution` grants (a database check requires every contribution grant to reference a claim), so an
ordinary user can never receive contribution credits through any API.

Automated settlement: with `settlement.mode = "automated"`, a claim with no suspicion flags, only
`settlement.auto_settle_activities` and `quoted_units <= settlement.auto_settle_max_units` is validated
(`review_mode: "automated"`) and issued at submission, within the daily and monthly caps. Everything else waits
in the manual review queue. The seed mode is `manual_review`.

## Owner endpoints (owner-scoped; there is no user parameter)

Web (session): `GET /app/credits`, `/app/credits/grants`, `/app/credits/entries?before=<entry id>&limit=50`,
`/app/credits/rewards`, `/app/credits/reservations`. Apps (bearer token): the same under `/api/client/v1/credits`.
All JSON, `Cache-Control: no-store`, 404 while the flag is off, 401 without a client token.

`GET /app/credits` (summary):

```json
{"contract":"billie-credits/1","enabled":true,"available":120,"reserved":0,"consumed":0,"issued":120,
 "pending_rewards":30,"pending_claims":1,
 "breakdown":[{"source":"contribution","issued":120,"available":120,"reserved":0,"consumed":0}, "...one per source"],
 "expiry":{"enabled":false,"next_expiring_at":null},
 "membership":{"founding_member":true,"contribution_rewards":true},
 "contributions":{"earned":120,"validated":2,"issued":2},
 "get_credits":{"available":false,"reason":"not_activated"},
 "policy":{"ledger":"ledger/1","rewards":"contributions/1","pricing":"pricing/1","provisional":true}}
```

Grants: `{id, source, units, available, reserved, consumed, revoked, expired, status, expires_at, expiry_active, provenance:{type, ref}, created_at}`.
Entries (newest first, `next_cursor`): `{id, kind, units, source, grant_id, reservation_id, feature, operation, memo, created_at}`;
kinds are `issue reserve release settle reverse_charge revoke expire`.
Rewards: claims `{id, status, contribution_type, contribution_ref, activities, validated_activities, quoted_units, approved_units, policy_version, created_at, validated_at, issued_at, rejected_at, rejection_reason, reversed_at}` plus `membership`.
Reservations: `{id, status, units, settled_units, feature, expires_at, closed_at, close_reason}`.
Errors: `{"error": "<code>"}` with 403/404/409/422/429.

## Developer administration (`/supportadmin/credits`, 404 for everyone else)

| Method | Path | Body | Effect |
|---|---|---|---|
| GET | `/supportadmin/credits?status=pending` | | Review queue (HTML or JSON) |
| POST | `/supportadmin/credits/claims/:id/validate` | `activities[]` (verified subset), `quality_adjustment_percent`, `issue=0` to validate only | Validate (server-priced, capped at `per_claim_max_units`) then issue |
| POST | `/supportadmin/credits/claims/:id/reject` | `reason` | Reject an open claim |
| POST | `/supportadmin/credits/claims/:id/reverse` | `reason` | Reverse an issued claim: revoke its unspent units; spent units stay spent |
| POST | `/supportadmin/credits/adjustments` | `user_id`, `units` (signed), `reason`, `idempotency_key` | + issues compensation, − revokes available units |
| GET | `/supportadmin/credits/reconciliation[?user_id=]` | | Ledger replay vs stored projection |
| GET | `/supportadmin/credits/analytics` | | Issued/consumed/outstanding, validation rate, abuse, provider cost |
| GET/POST | `/supportadmin/credits/policies[/:kind]` | `settings` (JSON), `note` | View / save rewards, ledger, pricing policy versions |

Reviewers cannot review their own claims (`review.allow_self_review = false`).

## Ledger services (internal; not exposed to clients)

`BillieCredits::Accounting`: `grant!` (promotional/compensation/referral), `reserve!(user:, units:, feature:, idempotency_key:)`,
`settle!(user:, reservation_id:, units:, idempotency_key:)`, `release!`, `reverse_charge!`, `revoke_grant!`, `adjust!`,
`expire_reservations!` (reaper), `expire_grants!` (inert while expiry is disabled). Every write locks the wallet row,
then grants in id order, and records an operation keyed by `(wallet, idempotency_key)` with a request digest:
an exact replay returns the stored result (`"replayed": true`), a different request under the same key is a
`conflict`. Units are integers; floats and numeric strings with decimals are refused. Lock order across the system:
membership grant → reward claim → wallet → grants.

`BillieCredits::Pricing.estimate(feature:)` returns credit units from the pricing policy (0 while inactive).
`BillieCredits::Reconciliation.check(wallet)` replays ledger lines against the per-grant projection.
`BillieCredits::Allocations.allocate!` (subscription periods) and `BillieCredits::Purchases.fulfill!` are contracts
for future payment adapters and are disabled.

## Tables

`billie_credit_wallets`, `billie_credit_grants`, `billie_credit_operations`, `billie_credit_entries` (immutable),
`billie_credit_reservations`, `billie_credit_reward_claims`, `billie_credit_audit_events` (append-only:
membership grants/revocations, every eligibility/review/policy decision), `billie_credit_policy_versions`.
Public ids are UUIDs; there is no balance column on users or wallets.
