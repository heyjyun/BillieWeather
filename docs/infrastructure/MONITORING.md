# Production monitoring (Cloud Monitoring)

Status: **prepared, not applied.** `ops/cloud-run/monitoring.py` defines the Production uptime checks and
alert policies for project `billieweather`. Nothing exists in Cloud Monitoring until the owner runs it with
`--apply`.

## What it creates

All resources are identified by display name. A resource whose display name already exists is left as it is,
so the script can be re-run safely. It never updates or deletes anything.

| Resource | Display name | Definition |
| --- | --- | --- |
| Email notification channel | `BillieWeather on-call email` | address given with `--email` (not stored in the repository) |
| Uptime check | `BillieWeather uptime api` | `GET https://api.billieweather.com/up`, TLS validated, 2xx expected, every 60 s, 10 s timeout |
| Uptime check | `BillieWeather uptime id` | `GET https://id.billieweather.com/health`, same settings |
| Uptime check (optional, `--include-render`) | `BillieWeather uptime render` | `GET https://web-68wd.onrender.com/up` |
| Alert policy (one per check) | `BillieWeather uptime failing: <label>` | the check fails from more than one checker region, held for 60 s |
| Alert policy | `BillieWeather 5xx ratio: billie-prod-rails` | more than 5% of `run.googleapis.com/request_count` answered 5xx for 5 minutes |
| Alert policy | `BillieWeather 5xx ratio: billie-prod-identity` | same, for the Identity service |

Every policy notifies the email channel and closes itself 30 minutes after recovery.

## Apply (owner)

Run from the main checkout with a gcloud account that has `roles/monitoring.editor` on `billieweather`. The
only credential used is that account's access token, sent in the Authorization header.

```sh
# 1. Review: lists the existing resources (read-only) and prints what would be created.
python3 -I ops/cloud-run/monitoring.py --email <alerts-address>
#    Or without any API call, printing the full request bodies:
python3 -I ops/cloud-run/monitoring.py --email <alerts-address> --offline

# 2. Create the missing resources.
python3 -I ops/cloud-run/monitoring.py --email <alerts-address> --apply
```

Cloud Monitoring sends a verification email to the new channel's address. Confirm it, then check that the
uptime checks report green in the console (Monitoring > Uptime checks). The checks go through the public
hostnames, so Cloudflare must let Google's uptime checker IPs reach `/up` and `/health`. If a check fails only
from Google's checkers, review the Cloudflare WAF and bot settings for those two paths
([DOMAIN_AND_CLOUDFLARE.md](DOMAIN_AND_CLOUDFLARE.md)).

Cost: uptime checks and alerting on Cloud Run metrics fall within the Cloud Monitoring free allotment at this
volume (three checks at 60 s). Re-check the current pricing page before applying.

## Rollback

Delete the resources by name. List them first to get their resource names:

```sh
gcloud monitoring policies list --project billieweather --filter='displayName:"BillieWeather"' --format='value(name,displayName)'
gcloud monitoring uptime list-configs --project billieweather --format='value(name,displayName)'
gcloud beta monitoring channels list --project billieweather --filter='displayName="BillieWeather on-call email"' --format='value(name)'

gcloud monitoring policies delete <policy-name> --project billieweather
gcloud monitoring uptime delete <uptime-check-id> --project billieweather
gcloud beta monitoring channels delete <channel-name> --project billieweather
```

The `channels` commands need the gcloud `beta` component (`gcloud components install beta`).
Delete the alert policies before the channel and the uptime checks they reference. To pause alerting without
deleting anything, disable the policies instead
(`gcloud monitoring policies update <policy-name> --no-enabled`).

## Tests

`python3 -I ops/cloud-run/test_monitoring.py` runs the script against an in-memory Cloud Monitoring fake
(mocked, no network): dry run, offline mode, creation and linking, idempotency, pagination and error handling.
