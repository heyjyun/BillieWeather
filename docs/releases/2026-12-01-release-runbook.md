# Release runbook, 2026-12-01 (owner-run)

> **Superseded (2026-12-01).** The Codex Master Commander role no longer exists. Production releases follow
> [docs/operations/RELEASE_POLICY.md](../operations/RELEASE_POLICY.md) and
> [AUTHORIZED_OPERATIONS.md](../operations/AUTHORIZED_OPERATIONS.md): the session the owner instructs owns the release.
> This document is kept as history only.

The ordered commands for taking Production from Render to Cloud Run for the MVP: a public Production web app
with registration and mandatory email verification, Google sign-in, sign-in, password reset and sign-out.
**Each step has a gate label. Every step marked OWNER needs the owner's explicit approval for that step.**
An earlier approval never covers a later step or a new migration. AI sessions only prepare: they never push,
deploy, migrate Production, write Secret Manager/IAM/Cloud Run, change DNS, send real email or replace the
Stable app.

Background, test evidence and design decisions are in [the takeover record](2026-12-01-production-takeover.md).
Client builds (Stable macOS, Web, Dev, Windows, mobile) are in
[the client release checklist](2026-12-01-client-release-checklist.md); this runbook does not duplicate it.
No secret value appears here, and none of these commands prints one.

## Scope: which path is P0 tonight

The release status ([2026-11-30-RELEASE-STATUS.md](2026-11-30-RELEASE-STATUS.md), owned by the release commander)
is the source of truth for priorities. Two paths exist, and this runbook covers only the second:

| Path | What it gives | What it does not give | Where |
| --- | --- | --- | --- |
| **P0 tonight (status doc): Render as it is** | `https://web-68wd.onrender.com` (release `34a5f6d`) is public; an owner-created reviewer account can sign in. No push, migration or deploy | No self-service registration (web sign-up is closed on purpose: Render has no email verification and no Identity service), no Google sign-in (no `GOOGLE_*` on Render, and the Production OAuth client registers only `api.`/`id.billieweather.com`), cold starts over 25 s | status doc, "Shortest safe path" |
| **P1: Cloud Run + Cloudflare (this runbook)** | `https://api.billieweather.com` + `https://id.billieweather.com`: registration with the mandatory emailed code (Identity + Postmark), Google sign-in, sign-in, password reset, sign-out, always-on (min 1 instance) | — | steps R–8 below |

So the MVP goal "registration with mandatory email verification + Google sign-in" is reachable **only** through P1.
If P1 cannot finish tonight, P0 is the fallback, and it does not meet that goal. Render stays the live Production
backend until step 6; every step before step 6 leaves it untouched and is invisible to users. After step 6, Render
is the rollback target.

Gate labels:

| Label | Meaning |
| --- | --- |
| `READ-ONLY` | No approval needed. Reads state only |
| `OWNER: commit` | Owner (or a session the owner directs) commits on `main`. No external effect |
| `OWNER: push` | Publishes to GitHub. Never force |
| `OWNER: migration` | Writes the Production database. Needs `BILLIE_RELEASE_APPROVAL` |
| `OWNER: deploy` | Creates/updates Production Cloud Run. Needs the **same** `BILLIE_RELEASE_APPROVAL` (see step 5) |
| `OWNER: domain` | Public routing: Cloudflare and the `allUsers` invoker |
| `OWNER: IAM` | Project IAM write |
| `OWNER: real email` | Sends a real email through Production Postmark. Each one needs the owner's authorization |
| `OWNER: Stable` | Builds or installs the Stable app |

Set once per shell (zsh on the MacBook):

```sh
cd ~/Documents/Developer/Developping/BillieWeather/billieweather
export SSL_CERT_FILE=/etc/ssl/cert.pem   # python.org Python may lack a CA bundle
REL=<full 40-character release commit on main>   # chosen in step R; every gate is recorded per commit
APPROVAL="<owner approval reference, e.g. BILLIE-PROD-RELEASE-20261201-01>"   # used by step 2 AND step 5
```

## Order at a glance

| # | Step | Gate | Status (2026-12-01 02:45Z) |
| --- | --- | --- | --- |
| 0 | Read-only state | `READ-ONLY` | done, results below |
| 0b | IAM/isolation; remove `roles/editor` from the compute default SA | `READ-ONLY`, then `OWNER: IAM` | checks done; removal pending |
| R | Freeze the release commit (pins, version, notes, Google bindings) | `OWNER: commit` | pending |
| 1 | Push `main` | `OWNER: push` | pending (origin/main = `80a6ed7`) |
| 2 | Pre-release backup, restore verification, Production migrations | `OWNER: migration` | pending: 7 Rails + 2 Identity |
| 3 | Postmark | done | **DONE** |
| 4 | Model prices | `OWNER` in the app | optional for the auth MVP |
| 5 | Cloud Run deploy (Rails + Identity) | `OWNER: deploy` | pending |
| 6 | Cloudflare cutover, public invoker, smoke, Identity gate | `OWNER: domain` | pending |
| 7 | Web acceptance (registration, Google, sign-in, reset, sign-out) | `OWNER: real email` | pending |
| 8 | Stable build, install, `release.sh acceptance` / `recovery` | `OWNER: Stable` | pending; see the client checklist |

## 0. Read-only state (`READ-ONLY`)

```sh
python3 -I ops/cloud-run/activate_prod.py check --commit "$REL"
gcloud run services list --project billieweather --region us-east5
python3 ops/release_db.py identity            # read-only Production identity, migration counts, user count
ops/backup-daily.sh status
```

Results on 2026-12-01 at about 02:55Z (`check --commit c78001e…`, which includes `d514439`, the Google bindings):

```
PASS     secret billie-prod-{rails-database-url,rails-signing-key,ai-primary-key,ai-deterministic-key,
         ai-key-derivation-salt,identity-database-url,identity-hmac-key,origin-auth-secret,gemini-model,
         postmark-token,mail-from,baie-s1/s2/s3-gemini-api-key,baie-key-registry,
         google-oauth-client-id,google-oauth-client-secret,identity-google-assertion-key,
         rails-identity-assertion-public-key} v1   (19 PASS, no extra accessors)
PENDING  service billie-prod-rails — ready=False min=1 max=1
PENDING  service billie-prod-identity — not created yet (HTTP 404); created by the deploy step
PENDING  release gate preflight / backup / rehearse / migrate for c78001e8f9e9
SUMMARY PASS=19 PENDING=6 FAIL=0
```

- Google secrets (metadata and IAM only): client ID/secret v1 (2026-12-01 02:35Z) readable by `billie-prod-rails`
  and `billie-prod-identity` only; the assertion private key by `billie-prod-identity` only; the public key by
  `billie-prod-rails` only.
- `billie-prod-rails`: no ready revision. `-00001` and `-00002` (created 2026-11-30 20:15Z, image `4b1cf8a`)
  failed the startup probe. Not serving, no public invoker. `billie-prod-identity` does not exist.
- Production database (live, read-only, 02:42Z): 178 Rails migrations, latest `20261129210000`; Identity
  `0001`, `0002`; runtime roles present; **0 users**. The 2026-11-30 migration of `80a6ed7` (approval
  `BILLIE-PROD-MIGRATION-20261130-01`) passed at 20:13Z and left restore point `release-restore-20261130-201311`
  (`br-weathered-mountain-bdkwhoqv`).
- Render web: Auto-Deploy **off**, not suspended, serving `34a5f6d`. Daily backup: last success
  2026-11-30 09:58Z, not encrypted (owner has not run `key-setup`).
- Offline tests (2026-12-01): `ops/cloud-run` `test_activate_prod` 7, `test_baie_key_fingerprints` 4,
  `test_baie_layers` 2, `test_postmark_test_send` 8, `test_verify_gemini` 9, `test_service` 8 (pytest), all pass;
  `ops/cloudflare` `test_activate` 5 and `worker.test.mjs` 9 pass. `build-release.sh <HEAD> 0d7b9c1 0d7b9c1 --plan`
  rebuilds both images. `check-grants.sh` needs Docker and published images, so it was not run.

### Verified deploy configuration (offline render of `deploy_prod.configs`, synthetic digest)

| | `billie-prod-identity` | `billie-prod-rails` |
| --- | --- | --- |
| Service account | `billie-prod-identity@` | `billie-prod-rails@` |
| Scaling | min 1, max 3 | min 1, max 3 (PostgreSQL shared state) |
| Public origin | `PUBLIC_URL=https://id.billieweather.com`, `BILLIE_PUBLIC_HOSTS=id.billieweather.com` | `BASE_URL=https://api.billieweather.com`, `BILLIE_PUBLIC_HOSTS=api.billieweather.com` |
| Email | `EMAIL_VERIFICATION_REQUIRED=true` (Production forces it; `false` is refused at boot), `MAIL_DELIVERY=postmark`, `POSTMARK_API_TOKEN`/`MAIL_FROM` from `billie-prod-postmark-token`/`billie-prod-mail-from` | `POSTMARK_API_TOKEN`/`MAIL_FROM` from the same two secrets (Devise mail: password reset, welcome) |
| Database | `billie-prod-identity-database-url`, pinned `ep-raspy-sound-bdlg3br7` / `neondb` / target marker | `billie-prod-rails-database-url`, same pins |
| Google | `GOOGLE_CLIENT_ID`/`_SECRET` from `billie-prod-google-oauth-client-*`, `GOOGLE_ASSERTION_PRIVATE_KEY` from `billie-prod-identity-google-assertion-key` | `GOOGLE_CLIENT_ID`/`_SECRET` from the same client, `BILLIE_IDENTITY_ASSERTION_PUBLIC_KEY` from `billie-prod-rails-identity-assertion-public-key` |
| Other | `TOKEN_HMAC_KEY`, `RATE_LIMIT_STORE=postgres`, `TRUSTED_PROXY_HOPS=1`, CORS Tauri origins + `https://api.billieweather.com`, origin guard | signing key, AI credential keys, origin guard, uploads bucket, BAIE S1–S3 mounts |

`service.py` binds the Google set only as a whole per service, and Identity refuses to boot in Production with
Google enabled but no assertion key. Every Development secret is `billie-dev-*`; no Production manifest names
one. The Production OAuth client's redirect URIs (probed against Google on 2026-11-30, see GOOGLE_SIGN_IN.md
"Verified state") are `https://api.billieweather.com/users/auth/google_oauth2/callback`
and `https://id.billieweather.com/v1/google/callback`, JavaScript origin `https://api.billieweather.com`
([GOOGLE_SIGN_IN.md](../infrastructure/GOOGLE_SIGN_IN.md); `ops/google-oauth-store.sh` checked them on storage).

**Product note for the MVP.** On the website, email/password sign-up is closed in Production by design
(`RegistrationsController#refuse_unverified_sign_up` redirects to sign-in, because Devise has no confirmable).
Email registration with the mandatory emailed code goes through Identity (`POST /v1/registrations` →
`/confirmation`), which the apps use and step 7 drives directly. Website accounts can also be created with
Google (Google asserts the verified address). If the MVP needs an email/password sign-up form on the website
itself, that is a code change that is not in this release.

## 0b. IAM and environment isolation

### Verified (2026-12-01, read-only)

- Project `billieweather` has no folder or organization ancestors, so no inherited IAM.
- `billie-prod-postmark-token` and `billie-prod-mail-from` are readable only by `billie-prod-rails` and
  `billie-prod-identity`.
- All 15 audited Production secrets have no accessor beyond their expected service accounts.
  `activate_prod.py check` now fails on any extra accessor (commit `d675f91`). The four Google secrets were
  checked by hand (step 0).
- Every `billie-dev-*` secret is readable only by `billie-dev-*` service accounts.
- No service account has SA-level IAM bindings (no impersonation grants such as `iam.serviceAccountUser` or
  `serviceAccountTokenCreator` on a specific SA).
- The Development service accounts have no project-level roles.
- **Finding:** the Compute Engine default service account `575127624994-compute@developer.gserviceaccount.com`
  has `roles/editor` at project level. Editor does not include `secretmanager.versions.access`, but it does include
  `iam.serviceAccounts.actAs` and `run.services.create`/`update`. That is an indirect path: anything acting as
  the compute SA could deploy a Cloud Run revision running as `billie-prod-rails` and read the Production
  secrets from inside it. Mitigating facts: it has no user-managed keys; no Cloud Run service or job runs as
  it (services use `billie-{dev,prod}-{rails,identity}`, the benchmark job uses `billie-fixture`); Compute
  Engine, Cloud Functions and Cloud Scheduler APIs are not enabled; every recent Cloud Build ran as
  `billie-build` (`ops/cloud-run/cloudbuild.yaml` sets `serviceAccount`). Note: the regional Cloud Build
  **default** service account is still the compute SA, so a build submitted without `serviceAccount` would run
  with Editor. Removing the role makes such a build fail instead, which is the intended outcome.

### Remove `roles/editor` from the compute default SA (`OWNER: IAM`, recommended before step 5)

Confirm nothing needs it (`READ-ONLY`). Expected: no line names `575127624994-compute@`.

```sh
gcloud run services list --project billieweather --region us-east5 --format='value(name,spec.template.spec.serviceAccountName)'
gcloud run jobs list --project billieweather --region us-east5 --format='value(name)' | while read -r j; do
  gcloud run jobs describe "$j" --project billieweather --region us-east5 \
    --format='value(metadata.name,spec.template.spec.template.spec.serviceAccountName)'; done
gcloud builds list --project billieweather --region us-east5 --limit 100 --format='value(serviceAccount)' | sort | uniq -c
gcloud builds list --project billieweather --limit 100 --format='value(serviceAccount)' | sort | uniq -c
gcloud iam service-accounts keys list --project billieweather --managed-by user \
  --iam-account 575127624994-compute@developer.gserviceaccount.com      # expect: Listed 0 items.
```

Apply, then verify (expect empty output):

```sh
gcloud projects remove-iam-policy-binding billieweather \
  --member=serviceAccount:575127624994-compute@developer.gserviceaccount.com --role=roles/editor --condition=None
gcloud projects get-iam-policy billieweather --flatten='bindings[].members' \
  --filter='bindings.members:575127624994-compute@developer.gserviceaccount.com' --format='value(bindings.role)'
```

Rollback (restores the exact previous binding):

```sh
gcloud projects add-iam-policy-binding billieweather \
  --member=serviceAccount:575127624994-compute@developer.gserviceaccount.com --role=roles/editor --condition=None
```

After the change, the next Development deploy and a `build-release.sh` build should still succeed (they use
`billie-build` and the dedicated runtime SAs). If one fails with a permission error naming the compute SA, roll
back and report it.

## R. Freeze the release commit (`OWNER: commit`, before the push)

Gates are recorded per commit (`~/BillieWeather-Releases/audit/<commit>/gates.jsonl`) and never carry over to a
new commit, and `release.sh identity` / `release-build.sh` read the pins from `ops/release-targets.env`. So
everything the later gates depend on must be in `$REL` **before** step 1. Committing any of it afterwards means
re-running every gate from `preflight`.

1. Wait until the in-flight sessions that touch the release path have committed and released their claims
   (`ops/main-commit.sh claims`). In particular, `activate_prod.py` must include the Google sign-in bindings
   (committed in `d514439`, so any `$REL` at or after it has them)
   (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `BILLIE_IDENTITY_ASSERTION_PUBLIC_KEY` for Rails;
   `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_ASSERTION_PRIVATE_KEY` for Identity). Without them the
   settings file from step 5 binds no Google secrets and Production has no Google sign-in. Check:

   ```sh
   git show "$REL:ops/cloud-run/activate_prod.py" | grep -c 'GOOGLE_'     # expect 6 or more
   ```

2. Production origin pins in `ops/release-targets.env`:

   ```sh
   BILLIE_PROD_API_URL=https://api.billieweather.com
   BILLIE_PROD_IDENTITY_URL=https://id.billieweather.com
   ```

   Nothing before step 6 reads these two values (preflight only checks the `https` scheme; migrate and the Cloud
   Run deploy do not use them), so pinning them early is safe.
3. Version bump and release notes (owner decides; **0.9.1 recommended**, because installed Stable 0.9.0 build
   179 pointed at Development). The bump touches `clients/universal/package.json`, `package-lock.json`,
   `src-tauri/Cargo.toml`, `Cargo.lock` **and the hard-coded `src-tauri/tauri.conf.json`
   `bundle.windows.wix.version`**, plus a new `docs/releases/<version>.md`. Details: the client checklist,
   "Version consistency".
4. Commit through `ops/main-commit.sh commit <label> -m "…" <paths>`, run `ops/doctor.sh --tests` on a
   `git archive` export of that commit, and set `REL` to it.

## 1. Push `main` (`OWNER: push`)

Policy: [GIT_SYNC.md](../dual-mac/GIT_SYNC.md). Render Auto-Deploy is Off (checked 2026-12-01), so a push never deploys.

```sh
git fetch origin
ops/git-sync.sh check origin/main..main   # secret and private-data scan of exactly what will publish
ops/lib/secret-guard.sh tree
ops/git-sync.sh push main                 # never force
git merge-base --is-ancestor "$REL" origin/main && echo "REL is on origin/main"
```

Rollback: none needed (a push has no runtime effect). Never force-push to undo it.

## 2. Pre-release backup, restore verification, Production migrations (`OWNER: migration`)

Pending at `main` `c78001e`, verified against Production (178 applied = 185 repo files − these 7; latest
applied `20261129210000`):

- Rails: `20261130170000_create_finance_knowledge_revisions`, `20261130170100_add_baie_routing_metadata`,
  `20261130190000_create_finance_learning_queues`, `20261130190100_add_learning_authorizations`,
  `20261130230000_record_baie_layer_accounting`, `20261201000100_create_billie_cache_entries`,
  `20261201000200_create_learning_orchestration`
- Identity: `0003_rate_limit_windows`, `0004_rate_limit_grants`

All are additive. Re-list them for the actual `$REL`:

```sh
git ls-tree --name-only "$REL" db/migrate/ | sed 's#.*/##' | awk -F_ '$1 > "20261129210000"'
git ls-tree --name-only "$REL" services/identity-api/identity_api/migrations/
```

Each stage refuses to run unless the one before it passed for the same commit
([RELEASE_WORKFLOW.md](../dual-mac/RELEASE_WORKFLOW.md)).

```sh
ops/backup-daily.sh status                 # READ-ONLY: last daily backup < 26 h
ops/release.sh preflight "$REL"            # READ-ONLY: REL on origin/main, Render Auto-Deploy off, tools
ops/release.sh backup    "$REL"            # READ-ONLY on Production: pg_dump + manifest (0600)
ops/release.sh rehearse  "$REL"            # full restore into a disposable cluster + the exact migrations
BILLIE_RELEASE_APPROVAL="$APPROVAL" ops/release.sh migrate "$REL"     # OWNER: migration
ops/release.sh status "$REL"
python3 ops/release_db.py identity         # READ-ONLY: confirm the result
```

Expected output:

- `backup`: `GATE backup: PASSED — /Users/…/BillieWeather-Backups/production/production-<time>Z.dump`
- `rehearse` (restore verification): `GATE rehearse: PASSED — verified and rehearsed: <dump>.verified.json, <dump>.rehearsal-<rel12>.json`.
  The rehearsal also runs the Identity schema check and the runtime-role privilege checks.
- `migrate`: log lines `Neon restore point created: release-restore-<time> (br-…)`, `Production Rails migrations
  applied in N s`, `Production Identity migrations applied: ['0003_rate_limit_windows', '0004_rate_limit_grants']`,
  `Production database at 20261201000200 (185 migrations); existing rows unchanged`, then
  `GATE migrate: PASSED — migrated: <dump>.production-<rel12>.json`. It also re-asserts the `BILLIE_DB_*` pins on
  the Render web service (no restart of user-visible behaviour; Render keeps serving `34a5f6d`).
- `release_db.py identity`: `rails_migrations: 185`, `latest_rails_migration: 20261201000200`,
  `identity_migrations` ending in `0004_rate_limit_grants`.

Optional extra restore check of the independent daily backup (local, no cloud): `ops/backup-daily.sh drill`.

**Rollback.** The migrations are additive, so Render (`34a5f6d`) and the old schema users keep working; the normal
response to a failure after `migrate` is to fix forward. A database rollback needs a separate owner
authorization and follows [BACKUP_AND_RECOVERY.md](../infrastructure/BACKUP_AND_RECOVERY.md):

1. Preferred: Neon Console → project `sparkling-sun-34139417` → branch `production` (protected) → **Restore** →
   from the restore point branch named in the `migrate` output (also in `<dump>.production-<rel12>.json` →
   `restore_point`), or to a timestamp just before that branch's `created_at`. Keep "preserve current state under a
   new name" on.
2. Then: `python3 ops/release_db.py identity` (expect 178 / `20261129210000` / Identity `0001`, `0002`), and confirm
   the runtime roles (see the role quirk in BACKUP_AND_RECOVERY.md, procedure B step 2).
3. Last resort: restore the verified dump of this release (`<dump>` above) as in procedure C.

## 3. Postmark (DONE)

Done on 2026-12-01. No further real test sends without a new owner authorization.

| Item | Result |
| --- | --- |
| Secrets | `billie-prod-postmark-token` v1 and `billie-prod-mail-from` v1 enabled (2026-12-01 02:11Z); accessors `billie-prod-rails`, `billie-prod-identity` only |
| Authorized test email | one send via `ops/cloud-run/postmark_test_send.py`, MessageID `aaeb6e74-254e-42ba-a0c3-6a26c0e657b4`, From `BillieWeather <noreply@billieweather.com>`, stream `outbound` (Default Transactional Stream) |
| Delivery | delivered 2026-12-01 02:16Z to `route1.mx.cloudflare.net` (`250 2.0.0 Ok`) |
| Receiving side (owner, Gmail original headers) | SPF pass, DKIM pass `d=billieweather.com`, DMARC pass, ARC pass; custom Return-Path `pm-bounces.billieweather.com` aligned; inbox delivery |
| DMARC record | published: `v=DMARC1; p=none; rua=mailto:…@dmarc-reports.cloudflare.net` |

Record: [EMAIL.md](../infrastructure/EMAIL.md) (`233e50f`). For reference, the tooling stays:
`activate_prod.py credentials --s2-model gemini-3.1-flash-lite` (read-only Postmark `/server` + sender shape, and
the Gemini S1 metadata / S2 / S3 checks; `--generate` approves one paid 8-token generation each for S2 and S3),
`baie_distinct.py` (DISTINCT/DUPLICATE only), and `postmark_test_send.py` (exit 0 delivered, 1 failed/bounced,
2 secrets pending, 3 timeout; **`OWNER: real email`**). Rotation: add a new version with
`read -rs V && printf %s "$V" | gcloud secrets versions add <secret> --project billieweather --data-file=- ; unset V`,
then redeploy both services with new settings (step 5).

## 4. Model prices (`OWNER`, in the app; optional for the auth MVP)

In Support admin → Model prices, enter the Production prices before any tier serves requests. S1: provider
`gemini_decisions`, model `gemini-decision-1`, input 100000, output 0. S2 and S3: Gemini per-million-token
prices. A tier with a cost ceiling but no price refuses every request (`blocked_by_policy`), so only S0 runs.
This can be done after step 6 on `https://api.billieweather.com`; registration and sign-in do not depend on it.

## 5. Production Cloud Run deploy (`OWNER: deploy`)

`deploy_prod.py` refuses unless `BILLIE_RELEASE_APPROVAL` equals the approval recorded by step 2's migration
report, so **use the same `$APPROVAL`**. The owner's approval reference therefore has to cover both the
migration and the deploy of `$REL`.

```sh
umask 077; mkdir -p ~/BillieWeather-Releases
python3 -I ops/cloud-run/activate_prod.py check --commit "$REL"      # expect FAIL=0 and all four release gates PASS
python3 -I ops/cloud-run/activate_prod.py settings ~/BillieWeather-Releases/$REL-cloudrun.json \
  --s3-limits RPM,MONTHLY_REQUESTS,MONTHLY_TOKENS,MONTHLY_COST_MICROS \
  --s2-model gemini-3.1-flash-lite --s2-limits RPM,MONTHLY_REQUESTS,MONTHLY_TOKENS,MONTHLY_COST_MICROS \
  --s1-limits RPM,MONTHLY_REQUESTS,MONTHLY_TOKENS,MONTHLY_COST_MICROS \
  --enable-receivables --enable-ask-billie-global \
  --admin-owner-id 22aeef3a-184c-4609-80f8-01917b26d94a   # admin@billieweather.com (AUTHORIZED_OPERATIONS.md)
# The settings file is the whole Rails environment: a variable set by hand with `gcloud run services update` is
# dropped by the next deploy. Without --admin-owner-id every admin page answers 404 (2026-12-04 regression,
# docs/audits/ADMIN_DEMO_STUDIO_REGRESSION_AUDIT.md). deploy_prod.py prints a WARNING naming any live variable it drops.
# Names only (values are version numbers, never secrets): confirm the Google bindings are present.
python3 -I -c 'import json,sys; s=json.load(open(sys.argv[1])); [print(k, s[k]["origin"], " ".join(sorted(s[k]["secret_versions"]))) for k in s]' \
  ~/BillieWeather-Releases/$REL-cloudrun.json
BILLIE_RELEASE_APPROVAL="$APPROVAL" \
  python3 -I ops/cloud-run/activate_prod.py deploy "$REL" ~/BillieWeather-Releases/$REL-cloudrun.json \
  --rails-image-commit 0d7b9c19d41b25b67ce1c4a1a1200579f7f8511b \
  --identity-image-commit 0d7b9c19d41b25b67ce1c4a1a1200579f7f8511b
python3 -I ops/cloud-run/activate_prod.py check --commit "$REL"
```

- Replace each `RPM,MONTHLY_…` with four positive integers. Leaving out `--s1-limits` deploys without S1 (`settings`
  then reports S1 PENDING). The settings file must not exist yet (it is created 0600).
- The names check must show `rails https://api.billieweather.com … BILLIE_IDENTITY_ASSERTION_PUBLIC_KEY …
  GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET … MAIL_FROM POSTMARK_API_TOKEN` and `identity https://id.billieweather.com
  … GOOGLE_ASSERTION_PRIVATE_KEY GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET MAIL_FROM POSTMARK_API_TOKEN TOKEN_HMAC_KEY`.
  If the `GOOGLE_*` names are missing, stop: `$REL` predates the Google bindings (step R.1).
- `0d7b9c1` is the latest image of both services; `build-release.sh` rebuilds whatever changed since then in Cloud
  Build as `billie-build` (both, for current `main`).
- Order: one command deploys **Rails, then Identity** (`deploy_prod.SERVICES`). Both stay IAM-private (no
  `allUsers`) and origin-guarded, and Render keeps serving, so the order has no user-visible effect; Rails does not
  call Identity at runtime (it verifies Identity's Ed25519 assertion with its public key). If Rails fails, Identity
  is not attempted.
- Expected output: per service `billie-prod-rails <revision> https://billie-prod-rails-575127624994.us-east5.run.app`
  and `billie-prod-identity <revision> https://billie-prod-identity-575127624994.us-east5.run.app` after the built-in
  smoke checks (anonymous 401/403; guarded path 403 without the origin header; `/up` or `/health` 200 and
  `/api/client/v1/account` 401 or `/v1/config` 200 with it), then
  `Cloud Run Production <REL>: Rails and Identity ready`, `GATE deploy: PASSED`, `PASS ops/release.sh deploy`.
  The final `check` shows both services `PASS … ready=True min=1 max=3`.

**Rollback.** Nothing is public yet, so no user is affected. Leave the services private and fix forward. A failed
revision gets no traffic (Cloud Run keeps the last ready one). To stop paying for an idle minimum instance, the owner
may run `gcloud run services delete billie-prod-identity --project billieweather --region us-east5` (it is recreated
by the next deploy); Rails can stay as it is.

## 6. Cloudflare cutover (`OWNER: domain`)

Prerequisites in [DOMAIN_AND_CLOUDFLARE.md](../infrastructure/DOMAIN_AND_CLOUDFLARE.md) (Owner steps): the scoped
Cloudflare token, and the `billieweather-com.l.ink` redirect rule changed so it no longer catches `api.` and `id.`.
The Google OAuth redirect URIs are already on the Production client (step 0). Still unverified (no API reads it):
the OAuth consent screen's Branding/Audience/publishing status in Google Cloud Console; check it before step 7.

```sh
printf 'Cloudflare API token: '; read -rs CLOUDFLARE_API_TOKEN; echo; export CLOUDFLARE_API_TOKEN
export CLOUDFLARE_ACCOUNT_ID=<account id> CLOUDFLARE_ZONE_ID=<billieweather.com zone id>
ops/cloudflare/activate.sh                                      # dry run, changes nothing
ops/cloudflare/activate.sh --apply                              # Worker, routes, DNS; prints the rollback state file
python3 -I ops/cloud-run/activate_prod.py open-origins          # dry run: PENDING per service
python3 -I ops/cloud-run/activate_prod.py open-origins --apply  # allUsers run.invoker on both services
ops/cloudflare/activate.sh --verify
python3 -I ops/cloud-run/activate_prod.py smoke
curl -s https://id.billieweather.com/v1/config; echo
ops/release.sh identity "$REL"
unset CLOUDFLARE_API_TOKEN
```

Expected:

- `open-origins --apply`: `PASS billie-prod-{rails,identity} public invoker`.
- `smoke`: PASS for `api…/up` 200, `api…/api/client/v1/account` 401, `api…/users/sign_in` 200 with HSTS,
  `id…/health` 200, both direct `run.app` origins refusing (401/403). **Known tool defect:** the `id…/v1/config`
  line currently reports `FAIL … email verification NOT required` because `smoke` reads a field name the service
  does not publish (fix pending, see the report). Judge that line by the `curl` output instead.
- `curl …/v1/config`: `"registration_open":true`, `"email_registration_open":true`, `"google_available":true`,
  `"google_sign_in":true`, `"mail_delivery":"postmark"`, `"email_verification":"required"`.
- `release.sh identity`: `GATE identity: PASSED — Identity https://id.billieweather.com: /health 200, registration
  open, email verification required, Postmark delivery, app CORS ok`.

**Rollback.**

```sh
ops/cloudflare/activate.sh --rollback ~/BillieWeather-Releases/cloudflare/state-<time>.json
gcloud run services remove-iam-policy-binding billie-prod-rails    --project billieweather --region us-east5 --member=allUsers --role=roles/run.invoker
gcloud run services remove-iam-policy-binding billie-prod-identity --project billieweather --region us-east5 --member=allUsers --role=roles/run.invoker
curl -s -o /dev/null -w '%{http_code}\n' https://web-68wd.onrender.com/up                       # expect 200
curl -s -o /dev/null -w '%{http_code}\n' https://web-68wd.onrender.com/api/client/v1/account    # expect 401
```

The migrations are additive, so Render runs on the newer schema. Database restore: step 2 rollback.

## 7. Web acceptance (`OWNER: real email`)

Run right after step 6. Each registration and each password reset sends **one real email** through Production
Postmark; the owner authorizes each one. Use a `@billieweather.com` address that routes to the owner's inbox and is
not yet registered in Production (Production has 0 users). Record every result (pass/fail, time, MessageID if
visible in Postmark) in a new file under `docs/releases/`. Do not use `ops/release.sh acceptance` here: it needs the
`install` gate (step 8).

```sh
printf 'Acceptance address: '; read -r ACCEPT_EMAIL; export ACCEPT_EMAIL
printf 'Acceptance password (6-128 chars): '; read -rs ACCEPT_PW; echo; export ACCEPT_PW
```

**7.1 Registration with the emailed code (Identity API).** Sends one email.

```sh
python3 -I - <<'PY'
import json, os, urllib.request, urllib.error
ID = "https://id.billieweather.com"
def call(path, body):
    req = urllib.request.Request(ID + path, json.dumps(body).encode(), {"Content-Type": "application/json", "User-Agent": "billie-acceptance"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r: return r.status, json.load(r)
    except urllib.error.HTTPError as e: return e.code, json.loads(e.read() or b"{}")
email, pw = os.environ["ACCEPT_EMAIL"], os.environ["ACCEPT_PW"]
status, reg = call("/v1/registrations", {"email": email, "password": pw, "password_confirmation": pw,
                                         "usage_region": "US", "nickname": "Release check", "locale": "en"})
print("register", status, {k: reg.get(k) for k in ("email", "code_length", "code_expires_at", "error")})
assert status == 202, "expected 202 pending verification"
code = input("8-digit code from the email: ").strip()
status, done = call(f"/v1/registrations/{reg['registration_id']}/confirmation",
                    {"registration_secret": reg["registration_secret"], "code": code})
print("confirm", status, done)
PY
```

Expected: `register 202` with `code_length 8` (never 201: 201 would mean verification was bypassed, which is a
FAIL). The email arrives from `BillieWeather <noreply@billieweather.com>`, subject "Verify your BillieWeather email",
with the code in the body only. `confirm 201 {'status': 'confirmed', 'email': …}`. A wrong code gives
`422 invalid_code` with `attempts_remaining`.

**7.2 Sign-in and sign-out (app API).** No email.

```sh
python3 -I - <<'PY'
import json, os, urllib.request, urllib.error
API = "https://api.billieweather.com/api/client/v1"
def call(method, path, body=None, token=None):
    head = {"Content-Type": "application/json", "User-Agent": "billie-acceptance"}
    if token: head["Authorization"] = "Bearer " + token
    req = urllib.request.Request(API + path, json.dumps(body).encode() if body is not None else None, head, method=method)
    try:
        with urllib.request.urlopen(req, timeout=30) as r: return r.status, (json.loads(r.read() or b"{}"))
    except urllib.error.HTTPError as e: return e.code, json.loads(e.read() or b"{}")
s, wrong = call("POST", "/session", {"email": os.environ["ACCEPT_EMAIL"], "password": "wrong-" + os.environ["ACCEPT_PW"]})
print("wrong password", s, wrong.get("error"))
s, session = call("POST", "/session", {"email": os.environ["ACCEPT_EMAIL"], "password": os.environ["ACCEPT_PW"]})
print("sign in", s); token = session.get("token")
print("account with token", call("GET", "/account", token=token)[0])
print("sign out", call("DELETE", "/session", token=token)[0])
print("account after sign-out", call("GET", "/account", token=token)[0])
PY
```

Expected: `wrong password 401 invalid_credentials`, `sign in 201`, `account with token 200`, `sign out 204`,
`account after sign-out 401`.

**7.3 Website (browser, private window).** Open `https://api.billieweather.com/users/sign_in`.

| Check | Action | Expected |
| --- | --- | --- |
| Web sign-up closed | open `/users/sign_up` | redirect to sign-in with "Create your account in the BillieWeather app…" |
| Sign-in | email + password from 7.1 | signed in, dashboard loads, URL stays on `api.billieweather.com` |
| Sign-out | account menu → Sign out | back on the sign-in page; reloading a private page asks for sign-in |
| Password reset (one email) | "Forgot your password?" → the 7.1 address | email from `BillieWeather <noreply@billieweather.com>` with a link to `https://api.billieweather.com/users/password/edit?reset_password_token=…`; set a new password; sign in with the new password works, the old one fails |
| Google sign-in | sign out, then "Sign in with Google" with a Google account | Google consent, return to `https://api.billieweather.com/users/auth/google_oauth2/callback`, signed in. A new Google address creates an account (Google asserts the verified address; no code email); a Google address equal to the 7.1 address asks to link with the password first |
| Google sign-out | Sign out | back on the sign-in page |

Then `unset ACCEPT_PW ACCEPT_EMAIL`. Optional (app path): the Stable or Dev app's "Sign in with Google" uses
`https://id.billieweather.com/v1/google/callback`; covered by the client checklist.

**Rollback** for any failed check that affects users: step 6 rollback (Render keeps serving). Acceptance accounts
can stay (they are owner accounts) or be deleted from Settings → Privacy.

## 8. Stable release and the remaining gates (`OWNER: Stable`)

Version, pins and notes are already in `$REL` (step R). Follow
[the client release checklist](2026-12-01-client-release-checklist.md) ("Release sequence", macOS Stable). The
gate order in `ops/release.sh` is `deploy → identity → stable-build → install → acceptance → recovery`:

```sh
git tag -a v<version> "$REL" -m "BillieWeather <version>"   # local tag; push it only with the owner's push approval
ops/release.sh stable-build "$REL"     # from a clean checkout at $REL (HEAD must equal $REL)
ops/install-stable.sh --check ~/BillieWeather-Releases/<version>
ops/release.sh install "$REL"          # on the MacBook; backs up app and data first
ops/release.sh acceptance "$REL"       # API smoke incl. /users/sign_up 30x and identity /health 200
ops/release.sh recovery   "$REL"       # records the rollback paths; needs the verified backup
```

Rollback: `ops/install-stable.sh --rollback`.

## Development Cloud Run with BAIE mounts (routine Development, not owner-gated)

The Development Cloud Run Rails mounts no BAIE secrets. `deploy_dev.py` has no `--baie-layer` passthrough. Use an
image at or after `e654d3d` and render the body with `service.py`. All limits are positive but tiny (1/1/1/1). The
tiers stay blocked for three independent reasons: no `BILLIE_DEV_AI_LIVE` (no `--enable-dev-live`), so
`live_enabled?` is false on Development infrastructure; no Development model price with a cost cap, so the tier is
`blocked_by_policy`; and a 1-token monthly cap.

```sh
python3 -B ops/cloud-run/service.py dev rails sha256:<rails digest at the chosen commit> \
  --secret-version DATABASE_URL=1 --secret-version BILLIE_SECRET_KEY_BASE=1 \
  --baie-layer S1,decision,gemini-decision-1,,1,1,1,1 \
  --baie-layer S2,flash-lite,gemini-3.1-flash-lite,,1,1,1,1 \
  --baie-layer S3,flash,gemini-3.8-flash,,1,1,1,1 > "$TMPDIR/dev-rails.json"
curl -fsS -X PATCH -H "Authorization: Bearer $(gcloud auth print-access-token)" -H 'Content-Type: application/json' \
  --data @"$TMPDIR/dev-rails.json" \
  "https://run.googleapis.com/v2/projects/billieweather/locations/us-east5/services/billie-dev-rails?updateMask=template,scaling" >/dev/null
```

After it is ready, repeat the smoke checks from `deploy_dev.py`: anonymous `/up` is 401/403, `/up` with an invoker
token is 200, and `/api/client/v1/account` is 401.

## Cleanup candidates (OWNER, optional)

These secrets have no versions and no running revision references them: `billie-prod-gemini-api-key` (legacy
shared key), `billie-prod-openai-api-key`, `billie-prod-openai-model`, `billie-dev-redis-url`. The TypeSafe Jev S1
secrets are already gone. Keep `billie-prod-gemini-model`, because `activate_prod.py settings` reads the S3 model
from it. Neon restore points `release-restore-20261129-081246` and `release-restore-20261130-201311` can go once
this release is accepted (keep the one `migrate` creates for this release until then).
