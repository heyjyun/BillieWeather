# Authorized Production operations

Owner policy, 2026-12-01. It supersedes older conflicting text in release docs and handoffs.

## Policy

- An explicit owner instruction authorizes the operation it names. Agents execute authorized Production
  operations directly: account creation and management, database maintenance, configuration changes,
  migrations, deploys and pushes. They complete the task without asking for confirmation again.
- The latest explicit owner instruction supersedes conflicting historical project instructions.
- Without an instruction, agents do not start Production operations on their own initiative.
- There is no release commander role. The session the owner instructs owns that release end to end and
  coordinates with other active sessions (one Production release at a time).
- How a release runs, and when a restore rehearsal is required: [RELEASE_POLICY.md](RELEASE_POLICY.md). Database
  releases get a fresh backup and full rehearsal. Application releases (docs, UI, localization, legal, configuration)
  reuse recent verified recovery evidence, with no GPG unlock.

## Where a Production deploy goes (2026-12-05)

Production is Cloud Run behind the Cloudflare Worker `billie-prod-edge`. `ops/release.sh deploy` targets it (via
`ops/cloud-run/activate_prod.py settings`/`deploy`) and refuses without Cloud Run settings; a deploy counts only
when the serving revision, 100% traffic, image digest/build commit and public bundles are verified. Render `web` is
a preserved fallback: `ops/release.sh deploy-render-fallback` is never a Production release. HTTP 200 alone is not
evidence of a release. The final rollout can still meet Claude Code's own permission prompt; present it to the
owner, never route around it.

## Removed operational gates

| Gate | Where | Now |
| --- | --- | --- |
| Interactive terminal required for Production | `lib/tasks/billie_official_accounts.rake` (`check!`) | removed |
| `BILLIE_RELEASE_APPROVAL` required | `check!`, `lib/tasks/neon.rake` `release:migrate`, `ops/release.sh` migrate/deploy, `ops/release_db.py migrate`, `ops/infrastructure.py release`, `ops/cloudflare/site/deploy.sh --apply` | optional audit label; defaults to `auto-<commit12>` (deterministic, so the migrate and deploy records still match) |
| Typing `production` to continue | official-accounts rake tasks | removed |
| Account creation limited to four official addresses | `billie:accounts:provision` (new) | any address, standard user |
| No administrative email verification | `billie:accounts:provision VERIFIED=1` | records the address as verified |

Still gated by code another session has claimed (2026-12-01): `ops/cloud-run/deploy_prod.py`,
`ops/cloud-run/activate_prod.py`, `services/identity-api/identity_api/schema.py` and `maintenance.py` still read
`BILLIE_RELEASE_APPROVAL`. The scripts above always export a value, so they pass when run through the pipeline.
Remove their checks once those claims are released.

## Retained (application security, not approval gates)

Password hashing (Devise bcrypt, breach check), authentication and authorization, tenant isolation, the
standard-user/administrator boundary (owner policy 2026-12-01, final: an ordinary signed-in session of an account whose `finance_owner_uid` is in the per-environment `BILLIE_ADMIN_OWNER_IDS`; no 2FA, OTP or emailed binding; one rule for Support Admin, Login History, Demo Data Studio, Avo and Sidekiq; Production lists admin@billieweather.com, user 9, by its `finance_owner_uid` `22aeef3a-184c-4609-80f8-01917b26d94a`; numeric user ids are not accepted because they differ between databases),
transactions, backups (`ops/release.sh backup`, always encrypted; rehearsal per RELEASE_POLICY.md), audit records, environment separation (database
`billie_release.target` marker must match `TARGET`), closed public sign-up without verification, main-only hooks.

## Creating an account

```sh
umask 077; printf '%s' "<password>" > "$SCRATCH/pw"   # or omit the file and type it at the hidden prompt
DATABASE_URL=<production owner URL, read from Secret Manager into this process only> RAILS_ENV=production \
  BILLIE_ACCOUNT_PASSWORD_FILE="$SCRATCH/pw" bin/rails billie:accounts:provision TARGET=production EMAIL=a@b.c VERIFIED=1
rm -P "$SCRATCH/pw"
```

The password never goes in argv, Git, docs or logs. The task prints the user id, team id and email status only.
The identity schema allows only `email_code`/`google` as the verification method, so administrator verification
is stored with `email_code`; the task's printed audit line records `provisioned_by: billie:accounts:provision`.
