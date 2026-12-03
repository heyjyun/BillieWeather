# Production review of migration 20261203140000

Reviewed December 2, 2026 (America/Chicago). A8 has not executed this migration or deployed a replacement revision.

| Target | Fresh read-only evidence | Decision |
| --- | --- | --- |
| Synthetic Neon Development | Verified the pinned direct endpoint and the server's Development target marker. Of 28 users, four non-NULL values were present in consumed_timestep and four in otp_required_for_login. All five other counts were zero. | The owner's seven-empty-columns condition failed. No data or migration receipts were changed. |
| Neon Production | Verified the pinned Production endpoint, expected billie_release.target identity and transaction_read_only=on. Of 14 users, all seven non-NULL counts were zero. The schema_migrations receipt count for 20261203140000 was zero. | Read-only review. The owner has not authorized this Production column removal. |

Only aggregate counts were queried. The counts do not identify which users the two sets of four represent.

## Application compatibility and rollback

The current Rails revision with 100% Cloud Run traffic is billie-prod-rails-00017-klt. Artifact Registry associates its exact image digest with source tag d96338147d8812a397fbe4fa07b623f986f432bf. That source calls otp_required_for_login directly in the web SessionsController. The client session controller, Google sign-in and notification concern also contain OTP references. Removing the columns while this revision serves traffic, or routing traffic back to it afterward, risks failed authentication.

The Development source at 63198ffa and the reviewed integration source removed those runtime column references. The typed Rails migration has a reversible down direction, including the string-array backup-code column. Restoring empty columns cannot recover non-NULL values. The original nine-migration integration recorded successful rollback rehearsal on disposable PostgreSQL. A fresh encrypted environment-specific backup, a verified restore rehearsal and a compatible application rollback target are required for a future destructive Production release.

| Current rollback reference | Immutable image digest |
| --- | --- |
| billie-prod-rails-00017-klt | sha256:0254c2e018cc6bb2dd38975a9c6028486354b9b481566d103b55ee183336db88 |
| billie-prod-identity-00011-5zq | sha256:276dba79a69a4128add401f848b9df7c9dad8aae6525c7cf9ff046ad66d92227 |

Both revisions had 100% traffic at inspection. Public service origins are https://api.billieweather.com and https://id.billieweather.com. Multiple source tags point to the Identity digest, so it cannot identify a unique Identity commit.

## Owner decision

The owner deferred the removal in both environments and instructed A2 to retain the data. The exact
original migration is preserved under `db/deferred/` outside the Rails migration path. Migration
20261203160000 adds any missing nullable columns for installations that applied the earlier cleanup.
On databases that still have them it preserves every existing value. No receipt for the deferred
cleanup is synthesized. Earlier application images can keep reading the original columns.

## Future cleanup dependency

Keep the columns available through the application rollout and rollback window. Before a separately approved cleanup, recheck the live traffic revisions, all active authentication consumers, backup and restoration evidence, and seven aggregate counts. Record the migration receipt and basic service health after any authorized execution. No real-account login, production write, or runtime configuration change was part of this review.
