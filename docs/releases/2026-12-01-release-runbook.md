# Release runbook, 2026-12-01 (owner-run)

The ordered commands for taking Production from Render to Cloud Run. **Each step marked OWNER needs the
owner's explicit approval for that step.** An earlier approval never covers a later step or a new migration.
Background, test evidence and design decisions are in
[the takeover record](2026-12-01-production-takeover.md). This runbook does not repeat them. No secret
value appears here, and none of these commands prints one.

Set once per shell:

```sh
cd ~/Documents/Developer/Developping/BillieWeather/billieweather
REL=<release commit on main>          # the commit you push in step 1
export SSL_CERT_FILE=/etc/ssl/cert.pem # python.org Python may lack a CA bundle
```

## 0. Read-only state (no approval needed)

```sh
python3 -I ops/cloud-run/activate_prod.py check --commit "$REL"
gcloud run services list --project billieweather --region us-east5
```

Cloud state at the time of writing (2026-11-30, read-only checks): `billie-prod-rails` had no ready revision.
Its latest revision `-00002` failed its health check and ran the image from `4b1cf8a`. `billie-prod-identity`
did not exist. The Development services ran the `a4e4cab` image with no BAIE mounts. Every BAIE S1/S2/S3 key
and both registries had exactly one version, and only their own environment's Rails runtime could read them.
`billie-prod-postmark-token` and `billie-prod-mail-from` had no versions.

## 1. Push `main` (OWNER)

Policy: [GIT_SYNC.md](../dual-mac/GIT_SYNC.md). Before pushing, confirm that Render Auto-Deploy is still Off.

```sh
git fetch origin
ops/git-sync.sh check origin/main..main   # secret and private-data scan of exactly what will publish
ops/lib/secret-guard.sh tree
ops/git-sync.sh push main                 # never force
```

## 2. Production migrations (OWNER, needs a new approval reference)

Pending: Rails `20261130170000` … `20261201000100` and Identity `0003`, `0004`. All are additive. Check whether
later commits added more with `git diff --stat <last released>..$REL -- db/migrate services/identity-api`.
Each stage refuses to run unless the stage before it passed for the same commit. Details:
[RELEASE_WORKFLOW.md](../dual-mac/RELEASE_WORKFLOW.md).

```sh
ops/release.sh preflight "$REL"
ops/release.sh backup    "$REL"
ops/release.sh rehearse  "$REL"
BILLIE_RELEASE_APPROVAL="<owner ref: migrations at $REL>" ops/release.sh migrate "$REL"
ops/release.sh status "$REL"
```

## 3. Postmark credentials (OWNER adds the values)

Add each value with a hidden prompt, so it never reaches shell history or the screen:

```sh
read -rs V && printf %s "$V" | gcloud secrets versions add billie-prod-postmark-token --project billieweather --data-file=- ; unset V
read -rs V && printf %s "$V" | gcloud secrets versions add billie-prod-mail-from      --project billieweather --data-file=- ; unset V
```

The sender must be a confirmed Postmark sender signature or domain. Mailbox routing is described in
[EMAIL.md](../infrastructure/EMAIL.md). To verify, run the read-only Postmark `/server` call and the
sender-shape check:

```sh
python3 -I ops/cloud-run/activate_prod.py credentials --s2-model gemini-3.1-flash-lite
```

The same command also checks the S1 model (`gemini-decision-1`, metadata only, no decision is sent) and the S2
and S3 model access. Add `--generate` only to approve one 8-token paid generation each for S2 and S3. Then
confirm that the keys are independent:

```sh
python3 -I ops/cloud-run/baie_distinct.py   # no arguments; prints only a DISTINCT/DUPLICATE summary
```

Then send one end-to-end test: a realistic account-verification email (synthetic code and link, tag
`release-test`) from the Production sender to `admin@billieweather.com`, through the Production token. The
script waits for Postmark's Delivered event and prints only the MessageID and the events. Exit codes: 0 delivered, 1 failed or
bounced, 2 secrets pending, 3 timeout.

```sh
python3 -I ops/cloud-run/postmark_test_send.py
```

Confirm authentication on the receiving side. In the Cloudflare dashboard → billieweather.com → Email → Email
Routing → Activity, the message from `noreply@billieweather.com` should show SPF, DKIM and DMARC **pass**.
In Gmail (Show original), `dkim=pass header.d=billieweather.com`, `spf=pass` for
`pm-bounces.billieweather.com`, and `dmarc=pass`. A DKIM signature with d=billieweather.com plus a Return-Path on
`pm-bounces.billieweather.com` is what gives DMARC alignment. Postmark's default `pm.mtasv.net` Return-Path does not
align.

## 4. Model prices (OWNER, in the app)

In Support admin → Model prices, enter the Production prices before any tier serves requests. S1: provider
`gemini_decisions`, model `gemini-decision-1`, input 100000, output 0. S2 and S3: Gemini per-million-token
prices. A tier with a cost ceiling but no price refuses every request (`blocked_by_policy`), so only S0 runs.

## 5. Production Cloud Run deploy (OWNER, needs its own approval reference)

```sh
umask 077
python3 -I ops/cloud-run/activate_prod.py settings ~/BillieWeather-Releases/$REL-cloudrun.json \
  --s3-limits RPM,MONTHLY_REQUESTS,MONTHLY_TOKENS,MONTHLY_COST_MICROS \
  --s2-model gemini-3.1-flash-lite --s2-limits RPM,MONTHLY_REQUESTS,MONTHLY_TOKENS,MONTHLY_COST_MICROS \
  --s1-limits RPM,MONTHLY_REQUESTS,MONTHLY_TOKENS,MONTHLY_COST_MICROS
BILLIE_RELEASE_APPROVAL="<owner ref: Cloud Run deploy of $REL>" \
  python3 -I ops/cloud-run/activate_prod.py deploy "$REL" ~/BillieWeather-Releases/$REL-cloudrun.json \
  --rails-image-commit 0d7b9c19d41b25b67ce1c4a1a1200579f7f8511b \
  --identity-image-commit 0d7b9c19d41b25b67ce1c4a1a1200579f7f8511b
python3 -I ops/cloud-run/activate_prod.py check --commit "$REL"
```

- Every limit must be a positive integer. Leave out `--s1-limits` to deploy without S1 bound. `settings`
  then reports S1 as PENDING.
- The `--*-image-commit` values are the baselines that `build-release.sh` compares against. Use `0d7b9c1`
  (latest images for both services), so it rebuilds whatever changed since then.
- The new revisions are private (no `allUsers`) and guarded by the origin secret. Render keeps serving.

## 6. Cloudflare cutover (OWNER, domain approval)

Token scope, the l.ink redirect rule change and the Google OAuth redirect
(`https://id.billieweather.com/v1/google/callback`) are in
[DOMAIN_AND_CLOUDFLARE.md](../infrastructure/DOMAIN_AND_CLOUDFLARE.md) (Owner steps).

```sh
ops/cloudflare/activate.sh                 # dry run, changes nothing
ops/cloudflare/activate.sh --apply         # records a state file for rollback
python3 -I ops/cloud-run/activate_prod.py open-origins          # dry run
python3 -I ops/cloud-run/activate_prod.py open-origins --apply  # allUsers run.invoker on both services
ops/cloudflare/activate.sh --verify
python3 -I ops/cloud-run/activate_prod.py smoke
```

**Rollback:** `ops/cloudflare/activate.sh --rollback <state file>`. Then remove the `allUsers` invoker binding
from `billie-prod-rails` and `billie-prod-identity`, and confirm that Render `/up` returns 200 and
`/api/client/v1/account` returns 401. The migrations are additive, so Render runs on the newer schema. For a
database restore, use the release backup through the workflow in
[BACKUP_AND_RECOVERY.md](../infrastructure/BACKUP_AND_RECOVERY.md).

## 7. Acceptance (OWNER, synthetic account)

Register, verify the emailed code, sign in and out, reset the password, then sync, upload and run an AI
Insight. Record the results in `docs/releases/`. Then run:

```sh
ops/release.sh acceptance "$REL"
ops/release.sh recovery   "$REL"
```

## 8. Stable release prerequisites (OWNER)

1. Pin the Production origins (`api.` / `id.billieweather.com`) in `ops/release-targets.env`, and commit the pins.
2. Create a `vX.Y.Z` tag whose version matches Cargo and Tauri, and add release notes in `docs/releases/`.
3. Run `ops/release.sh stable-build <tag commit>` (runs `ops/release-build.sh`), then `ops/release.sh install`
   on the MacBook (`ops/install-stable.sh --check` first).

## Development Cloud Run with BAIE mounts (routine Development, not owner-gated)

The Development Cloud Run Rails (`billie-dev-rails-00001-d8g`, image `a4e4cab`) mounts no BAIE secrets.
`deploy_dev.py` has no `--baie-layer` passthrough. Use an image at or after `e654d3d` and render the body with
`service.py`. All limits are positive but tiny (1/1/1/1). The tiers stay blocked for three independent reasons:
no `BILLIE_DEV_AI_LIVE` (no `--enable-dev-live`), so `live_enabled?` is false on Development infrastructure; no
Development model price with a cost cap, so the tier is `blocked_by_policy`; and a 1-token monthly cap.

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

After it is ready, repeat the smoke checks from `deploy_dev.py`: anonymous `/up` is 401/403, `/up` with an
invoker token is 200, and `/api/client/v1/account` is 401.

## Cleanup candidates (OWNER, optional)

These secrets have no versions and no running revision references them: `billie-prod-gemini-api-key`
(legacy shared key), `billie-prod-openai-api-key`, `billie-prod-openai-model`, `billie-dev-redis-url`. The
TypeSafe Jev S1 secrets are already gone. Keep `billie-prod-gemini-model`, because `activate_prod.py settings`
reads the S3 model from it.
