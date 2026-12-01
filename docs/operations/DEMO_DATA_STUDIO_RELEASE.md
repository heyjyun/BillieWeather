# Demo Data Studio: Production deployment and rollback

Prepared 2026-12-01. **Not deployed.** Run only on an explicit owner instruction that names this release
(docs/operations/AUTHORIZED_OPERATIONS.md). Follows docs/operations/RELEASE_POLICY.md; this page lists only what is
specific to Demo Data Studio.

## Classification

A **database** release: it adds `db/migrate/20261201130500_create_demo_studio_tables.rb` (two new tables, foreign
keys and check constraints; additive only: no change to existing tables or rows). `ops/release.sh classify`
will say so; expect the full backup-restore rehearsal.

## Sequence

```sh
REL=<40-hex commit on origin/main that contains Demo Data Studio>
ops/release.sh classify  "$REL"      # expect: database (db/migrate, db/schema.rb)
ops/release.sh preflight "$REL"
ops/release.sh backup    "$REL"
ops/release.sh rehearse  "$REL"      # full restore + migration rehearsal in a disposable cluster
ops/release.sh migrate   "$REL"      # Neon restore point, then the additive migration
ops/cloud-run/build-release.sh "$REL" <live rails image commit> <live identity image commit>
gcloud run services update billie-prod-rails --project billieweather --region us-east5 --image <digest>
gcloud run services update-traffic billie-prod-rails --project billieweather --region us-east5 --to-revisions <new>=100
```

Identity is unchanged (no Identity code is touched). No new environment variable or secret is required.
Keep `REGISTRATION_ENABLED=true` on Identity and every existing Rails variable when rolling out by hand.
Optional: `BILLIE_FEATURE_RECEIVABLES=1` shows the Receivables tabs inside workspaces (the Studio scores the
receivables engine either way).

## Verification after rollout

1. Health and the standard acceptance gate (`ops/release.sh acceptance "$REL"`).
2. As an ordinary account: the sidebar has no Demo Data Studio entry; `GET /demo-studio` → 404; registration,
   sign-in and the module pages work as before.
3. As `admin@billieweather.com` (the account must exist in Production; create it through normal registration):
   the sidebar shows **Demo Data Studio** after Data Management → **Email the confirmation link** → open the
   link from the admin@ mailbox while signed in → **Confirm**. One Postmark email is sent; this is the owner's
   own action, not a test send.
4. Generate a 3-month workspace, preview it, **Open in BillieWeather**, **Return to Demo Data Studio**, then
   Delete it.

## Rollback

- Application: `gcloud run services update-traffic billie-prod-rails … --to-revisions <previous revision>=100`.
  The previous code ignores the two new tables.
- Data: delete every synthetic workspace user before or after rolling back if wanted. In the Rails console of
  the new revision: `DemoStudio::Workspace.find_each { |w| DemoStudio::Workspaces.delete!(w) }` then
  `DemoStudio::Workspaces.cleanup_orphans!`. Each synthetic user is on `@studio.billieweather.invalid`, so
  `User.where("email LIKE ?", "%@studio.billieweather.invalid").count` must be 0 afterwards.
- Schema: leave the tables in place (additive; harmless to older code). Dropping them is a destructive change and
  needs its own owner instruction and backup. The migrate gate's Neon restore point covers a full database
  rollback.

## Follow-up: synthetic library import (application release)

Demo Data Studio itself went live in Production on 2026-12-01 with 05c1475 (Rails `billie-prod-rails-00011-dwb`,
migration 20261201130500 applied). The library import (D1–D7, `vendor/demo_studio_library`) adds no migration.
It is an **application** release: `ops/release.sh classify` should say so. The data ships inside the image, so
nothing is uploaded. After rollout, while signed in as `admin@billieweather.com` and with the binding confirmed:
Demo Data Studio → **Import from the synthetic library** → **Import** for each profile. Each import creates its
own `ws-…@studio.billieweather.invalid` workspace, and its consistency panel must show every check passed.
Rollback: switch traffic back to the previous revision. Library workspaces are ordinary Studio workspaces;
delete them from the Studio page or with the data-cleanup commands above.
