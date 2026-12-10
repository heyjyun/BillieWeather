# Production rollback that keeps the approved controls

Owner instruction, 2026-12-06. A rollback must keep the invitation-only private beta (public registration closed on
Rails and Identity), the reviewed administrators, every required Production feature, authentication and data
integrity. Nothing here executes a rollback; it decides which rollback is allowed and how to run it.

## Why a traffic rollback can break the private beta

`gcloud run services update-traffic --to-revisions=<old>=100` serves the old revision's **environment** as well as
its code. The revisions before the private-beta release 27a8cba8 (`billie-prod-rails-00021-qj9`,
`billie-prod-identity-00013-f62`) have neither `BILLIE_PUBLIC_REGISTRATION=closed` / `REGISTRATION_ENABLED=false` nor
`BILLIE_ADMIN_OWNER_IDS`, and their code predates the switch (5a6832a1). Serving them would reopen public sign-up
(including Google sign-up on the website) and remove admin access.

## The check (read-only)

```sh
python3 -B ops/cloud-run/rollback_check.py serving                 # is what serves now compliant?
python3 -B ops/cloud-run/rollback_check.py candidates              # the newest revisions of each service
python3 -B ops/cloud-run/rollback_check.py check rails=<revision> identity=<revision>
```

For each revision it compares the live env with every `required` feature in `ops/production-features.json` and
the image's build-commit tag with each feature's `min_commit`:

| Verdict | Meaning | Allowed rollback |
| --- | --- | --- |
| COMPLIANT | env and code satisfy every required control | `gcloud run services update-traffic billie-prod-<svc> --to-revisions=<revision>=100` |
| REDEPLOY | code is new enough, env is missing a control | in-place `gcloud run services update billie-prod-<svc> --image <repo>/<svc>@<digest>`: the new revision keeps the **current** serving environment; never update-traffic to that revision |
| REFUSED | code predates a required control, or the image commit is unverifiable | do not roll back to it; roll forward with a fix |

Exit status 0 only when every checked revision is COMPLIANT.

## State on 2026-12-06 (validated live)

Serving: release 123f1a43, `billie-prod-rails-00025-tlg` / `billie-prod-identity-00017-b4t`, both COMPLIANT.

| Revision | Verdict |
| --- | --- |
| `billie-prod-rails-00022-4hx`, `-00036-yec`, `-00039-wey` (27a8cba8) | COMPLIANT: rollback targets |
| `billie-prod-identity-00014-l4x`, `-00024-giw`, `-00028-vim` (27a8cba8) | COMPLIANT: rollback targets |
| `billie-prod-rails-00021-qj9` (c4034493) | REFUSED: code predates 5a6832a1; no registration switch; no administrators |
| `billie-prod-identity-00013-f62` (00fe4904) | REFUSED: code predates 5a6832a1; `REGISTRATION_ENABLED=true` |

Revision numbers are not release order (no-traffic revisions are created by env updates and job re-pointing), so
always pick the target with `rollback_check.py candidates` and check it; never by number alone. Rolling back from
123f1a43 to 27a8cba8 keeps the closed registration and administrators, but drops the 123f1a43 fixes
(administrator-only invitations, unsent-invitation notices): the release owner decides whether that is acceptable.

## Procedure (for the release owner, under an owner instruction)

1. `rollback_check.py check rails=<target> identity=<target>`; stop unless COMPLIANT (or follow REDEPLOY). The
   revisions a release replaced are in `<audit>/<commit>/cloud-run-previous.json` (written by `deploy_prod.py`
   before its first change, so it exists even after a rollout that stopped part-way) and in
   `cloud-run-release.json`; `ops/release.sh recovery` records this check command with them, and the
   `update-traffic` command only as the COMPLIANT branch.
2. Roll back each service, then confirm 100% traffic on the intended revision.
3. Re-verify: `rollback_check.py serving`, `python3 -B ops/production_features.py check https://api.billieweather.com`,
   `python3 -B ops/admin_access.py check https://api.billieweather.com`, and the registration checks of
   `ops/release.sh identity` / `acceptance` (closed page, 403 refusals).
4. Data: Rails and Identity migrations are additive (RELEASE_POLICY.md), so older code runs on the current schema;
   a database restore is a separate, explicit decision using the migrate report's Neon restore point.
5. Re-point the scheduled jobs (SCHEDULED_JOBS.md) and record the rollback in the release audit.

Tests: `ops/cloud-run/test_rollback_check.py`, `ops/test_release_recovery.py` (offline).
