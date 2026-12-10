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
`expire_reservations!` / `sweep_reservations!` (reaper), `expire_grants!` / `sweep_grants!` (inert while expiry is
disabled), `sweep_closed_grants!` (repair). Every write locks the wallet row,
then grants in id order, and records an operation keyed by `(wallet, idempotency_key)` with a request digest:
an exact replay returns the stored result (`"replayed": true`), a different request under the same key is a
`conflict`. Units are integers; floats and numeric strings with decimals are refused. Lock order across the system:
membership grant → reward claim → wallet → grants.

`BillieCredits::Pricing.estimate(feature:)` returns credit units from the pricing policy (0 while inactive).
`BillieCredits::Reconciliation.check(wallet)` replays ledger lines against the per-grant projection and checks the
invariants below. `BillieCredits::Metering.with_hold` is the exactly-once charging helper (not wired to any request
path yet). `BillieCredits::Maintenance.call` is the periodic upkeep.
`BillieCredits::Allocations.allocate!` (subscription periods) and `BillieCredits::Purchases.fulfill!` are contracts
for future payment adapters and are disabled.

## Tables

`billie_credit_wallets`, `billie_credit_grants`, `billie_credit_operations`, `billie_credit_entries` (immutable),
`billie_credit_reservations`, `billie_credit_reward_claims`, `billie_credit_audit_events` (append-only:
membership grants/revocations, every eligibility/review/policy decision), `billie_credit_policy_versions`.
Public ids are UUIDs; there is no balance column on users or wallets.

## Durable accounting semantics (WS09, 2026-12-10)

Credits are off in Production (`BILLIE_FEATURE_BILLIE_CREDITS` unset, pricing policy `active: false`). Everything in
this section is implemented and tested against the local test database only; nothing is scheduled or enabled.

### The ledger

A wallet's balance is not stored anywhere. Each grant carries five buckets, and every change to them is written in
the same transaction as one or more immutable ledger lines (`billie_credit_entries`) under one operation
(`billie_credit_operations`):

| Line | Moves | Written by |
|---|---|---|
| `issue` | → available | `grant!`, reward claim issue, positive `adjust!` |
| `reserve` | available → reserved | `reserve!` |
| `settle` | reserved → consumed | `settle!` |
| `release` | reserved → available | `settle!` (unused part), `release!`, hold reaper |
| `reverse_charge` | consumed → available | `reverse_charge!` (refund of a charge; one per settle line, enforced by a unique index) |
| `revoke` | available → revoked | `revoke_grant!`, negative `adjust!`, sweep of units returned to a revoked grant |
| `expire` | available → expired | grant expiry, sweep of units returned to an expired grant |

### States

- Reservation: `held → settled` (charged 1..units, rest released) `| released` (task failed, cancelled, or settled
  with 0) `| expired` (reaper). Closed states are final. A settled reservation can additionally be reversed once
  (`close_reason: "reversed"`).
- Grant: `active → revoked` (full `revoke_grant!`, reward claim reversal) `| expired` (grant expiry, only while the
  ledger policy enables expiry). Closed states are final: there is no reopening.

### Invariants

1. Per grant: `available + reserved + consumed + revoked + expired = units` (database check constraint), and no
   bucket is negative.
2. A closed grant (revoked or expired) has `available = 0`. Nothing is ever left where no operation can reach it.
3. A grant's `reserved` units equal what open holds allocate to it; a closed reservation holds nothing.
4. Reservations never oversell: `reserve!` is all-or-nothing against the spendable units (active grants that are
   not past their expiry and allow the feature), under the wallet row lock.
5. Every reservation is eventually settled, released or expired (the reaper closes whatever its task left open).
6. Every write is recorded once per `(wallet, idempotency_key)`. An exact replay returns the stored result
   (`"replayed": true`) and writes nothing; a different request under the same key is a `conflict`.
7. The stored projection equals the replay of the ledger lines.

`BillieCredits::Reconciliation.check(wallet)` verifies 1, 2, 3, 5 (as `overdue_hold`: a hold more than one hour past
its expiry means the reaper is not running) and 7, plus grant/reserve operations that posted no line. It returns
`{ok:, mismatches:, violations:}` and never corrects anything. `check_all` walks every wallet in batches
(`failure_count` is exact, `failures` is a sample of 100, `truncated` says when a caller's `limit` cut it short).

### Revocation, expiry and refunds while a reservation is open

Before WS09, `revoke_grant!` marked a grant revoked while units were held, and the later release put those units
back into `available` of a grant nothing could spend, revoke or expire. Grant expiry had the mirror problem: it left
a grant with held units `active` under a one-time key, so every later run was a replay that did nothing.

Now:

- Revoking or expiring a grant takes its available units and **closes the grant at once**, also when units are held.
  The result reports `held_units`.
- **An open hold stays valid.** A task that was authorized before the revocation or expiry may still settle, and the
  settled units count as consumed. (Alternative considered: cancel open holds at revocation. Rejected: the provider
  call may already be running and paid for, and failing the settlement would either lose the charge or need a
  second, racy compensation path.)
- **Whatever comes back to a closed grant is swept in the same operation**: the `release` (or `reverse_charge`) line
  is followed by a `revoke` line on a revoked grant, or an `expire` line on an expired grant or an active grant
  already past its expiry date. `settle!`, `release!` and the reaper report it as `forfeited_units`. No new ledger
  line kind was needed, and the history shows both movements.
- **A refund into a closed grant is forfeited** (`reverse_charge!` returns `forfeited_units`). Alternative considered:
  reopen or extend the grant so the refund is spendable. Rejected: it would let a revoked (for example fraudulent)
  reward become spendable again through a refund, and it makes "closed" non-final. When a person should get the
  units back, a developer issues a `compensation` grant (`POST /supportadmin/credits/adjustments`), which is audited.
- A partial revocation (`units:` given) leaves the grant active; released units stay available.
- A frozen wallet refuses every user-driven write, but the reaper and grant expiry still run on it: they spend nothing.
- Units stranded by the old behaviour are repaired by `Accounting.sweep_closed_grants!` (one sweeping line per grant,
  part of maintenance). Credits were never enabled in Production, so none are expected there.

### Lock order and transactions

Membership grant → reward claim → wallet → reservation and grants (grants in ascending id; settlement, release and
refund lock the reservation before its grants, which cannot deadlock because every write holds the wallet row first).
`Reconciliation.check` takes the wallet row `FOR SHARE`, so it never reads a half-committed write. Every `Accounting` write runs in its
own transaction, or in a savepoint inside the caller's, so a refused write leaves no line behind.

### Idempotency keys

| Writer | Key |
|---|---|
| Caller-supplied operations | the caller's key, `[A-Za-z0-9:_.-]{1,160}` |
| `Metering.with_hold` | `reserve:<request key>`, `settle:<request key>`, `release:<request key>` (retry after a failed attempt: suffix `:2` … `:5`) |
| Hold reaper | `expire-reservation:<reservation id>` |
| Grant expiry | `expire-grant:<grant id>` (`…:close` for a grant the pre-WS09 code visited and left open) |
| Reward claim reversal | `reverse-claim:<claim id>` |
| Subscription allocation (disabled) | `allocation:<plan>:<period>` |

### Metering contract (`BillieCredits::Metering.with_hold`)

`with_hold(user:, feature:, request_key:) { |hold| … }` charges one task exactly once:

1. `Pricing.estimate(feature:)`. While the flag is off, pricing is inactive, the feature is free or has no tariff,
   the block runs and nothing is written (`status: "not_chargeable"`). This is the Production state.
2. `reserve!` under `reserve:<request key>`. `InsufficientCredits` is raised before the task runs.
3. The block runs. If it raises (including cancellation), the hold is released and the error is re-raised: a failed
   task is never charged.
4. `settle!` under `settle:<request key>` for `hold.charge` units (default: all held; the block may lower it).

Retries under the same request key (an earlier attempt is found by its key alone, so a tariff or hold-lifetime change
between attempts does not turn a retry into a conflict):

| Earlier attempt | What the retry gets |
|---|---|
| finished and was charged (also for 0 units) | the same reservation, `hold.settled?` true: the caller returns its stored result and must not repeat the work; nothing more is charged |
| died or is still running (hold open) | the same hold; whichever attempt settles first is the one charge. A retry that fails on a hold it did not open does not release it (the earlier attempt may still settle); the reaper closes it if nobody does |
| died and its hold is past its expiry, not yet reaped | the stale hold is released (`expired_before_retry`, no charge) and the retry gets a new hold under the next attempt suffix |
| failed (hold released or expired) | a new hold under the next attempt suffix, charged once on success |

If the task outlives its hold, the settlement is refused (`ReservationExpired`), nothing is charged
(`status: "expired"`) and the hold is closed. The reservation TTL (default 900 s, ledger policy) must therefore exceed
the task's own time budget.

If the wallet is frozen or the feature flag is turned off while a task runs, the settlement is refused (`Forbidden`,
`Disabled`) and the error reaches the caller after the work: the task is not charged and its hold is closed by the
reaper once its time is up (while the flag is off nothing runs, including the reaper; the hold is closed by the first
maintenance run after the flag is back on).

Provider cost metering (`Ai::UsageMeter`, `ai_usage_events`) is separate from credit units and is not changed here.
The helper is not called from any request path: wiring a feature to it is a product decision that also needs an
active pricing policy.

### Maintenance (`BillieCredits::Maintenance`, `BillieCredits::MaintenanceJob`, `rake billie:credits:maintenance`)

One idempotent run: expire overdue holds (batches, each hold in its own transaction, one failure does not stop the
rest), expire grants past their expiry (inert while expiry is disabled), sweep closed grants, reconcile every wallet.
It returns counts and public ids, does nothing while the flag is off, and fails (rake exit 1, job error) when a hold
could not be closed or reconciliation is not clean. **It is not scheduled anywhere**; the prepared scheduling step is
in docs/operations/SCHEDULED_JOBS.md.

### Tests

`test/services/billie_credits/open_holds_test.rb` (revocation, expiry and refunds with open holds),
`ledger_property_test.rb` (random operation sequences from fixed seeds against an independent model, invariants
checked after every step), `concurrency_test.rb` (real threads and connections: parallel reservations, settle vs
release vs reaper, revoke vs reserve, same-key replays, two maintenance runs), `metering_test.rb`,
`test/jobs/billie_credits/maintenance_job_test.rb`. No AI provider is involved in any of them.
