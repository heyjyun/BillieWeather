# Infrastructure cost audit (read-only, 2026-12-09)

Author: claude-002f0a8f. Nothing was changed or deleted. Measured values come from `gcloud` (project
`billieweather`, us-east5), `neonctl`, Cloud Monitoring and repo files. Items marked **(unverified)** could not be
confirmed: list prices come from memory because cloud.google.com/run/pricing returned no table to the fetch tool, and
the Neon and Cloudflare bills are not visible from here. Re-check prices before quoting them to the owner.

## 1. Inventory (measured)

| Area | Finding |
| --- | --- |
| Cloud Run services | 4: `billie-prod-rails` (8 vCPU/16 GiB, max 1), `billie-prod-identity` (2 vCPU/4 GiB, max 1), `billie-dev-rails`, `billie-dev-identity` (min 0, boost on). All `cpu-throttling=true` (request-based), boost off on prod. No `minScale` set on prod (zero). |
| Old revisions | prod-rails 29, prod-identity 22, dev-rails 10, dev-identity 4 (65 total). Revisions are not billed; only the images they pin matter. |
| Cloud Run jobs | 7: `billie-prod-fx`, `-identity-retention`, `-privacy-retention`, `-command-retention`, `-insight-outcomes`, `billie-presentation-benchmark`, `perf-rtt-probe` (us-east1, public python image). Last 30 d: fx 1.9 h, identity-retention 0.6 h, others under 0.1 h. |
| Cloud Scheduler | 5 jobs, all in **us-east4** (3 enabled: fx hourly, identity-retention hourly, privacy-retention daily; 2 paused: command-retention, insight-outcomes). Free allowance is 3 jobs per billing account, and paused jobs still count. Overage 2 x $0.10 = about **$0.20/month**. |
| Artifact Registry `billie-images` | 6.34 GB reported (billable), 58 digests: rails 40, identity 17, benchmark 1. Created 2026-11-30 to 2026-12-08 (22 on 11-30, 22 on 12-01, 14 later). Free 0.5 GB, then about $0.10/GB: about **$0.58/month** **(price unverified)**. |
| Cloud Logging | 116.7 MB ingested in 30 d (free 50 GiB/project/month). Only the default `_Required` (400 d) and `_Default` (30 d) buckets and sinks; no custom sinks, no BigQuery/PubSub export. Cost 0. |
| Cloud Storage | `billieweather-build-575127624994` 51.7 MB, `billieweather_cloudbuild` (US multi-region) 1.9 MB, `billieweather-{dev,production}-uploads-575127624994` empty (all in US-EAST5 except cloudbuild). Under $0.01/month. us-east5 is not in the 5 GB always-free regions. |
| Secret Manager | 35 secrets, 31 enabled versions (free 6; about $0.06 per active version/month) = about **$1.50/month** **(unverified price)**. Access count metric is not exposed (404); access volume is one read per Cloud Run instance start and job run (hundreds per month at most, under the 10,000 free). |
| Cloud Build | `gcloud builds list` returned no builds. Images are built outside Cloud Build (the build bucket exists only for source staging). 0. |
| Enabled APIs that can bill | Cloud Run, Artifact Registry, Cloud Scheduler, Secret Manager, Logging, Storage, Cloud Build (idle). BigQuery family, Dataform, Dataplex, Pub/Sub, Datastore, generativelanguage (Gemini API key use bills per call), Drive/Picker are enabled but showed no resources. `billingbudgets.googleapis.com` is **disabled**. |
| Budgets and alerts | **None readable.** `gcloud billing budgets list` failed (Budgets API disabled, no quota project, account lacks billing-account permission on `01A366-EDD6D0-557BE1`). Assume there is no budget alert. |
| Egress | Cloud Run to Neon (AWS us-east-2) and to Cloudflare is internet egress (first 1 GB/month free for North America, then about $0.12/GB **(unverified)**). Neon reports 1.53 GB lifetime transfer for prod, so negligible. |

## 2. Neon

Org `org-orange-rain-26763420`: plan **Launch** (usage-based). Projects (all aws-us-east-2):

| Project | Branches | Logical size (default branch) | Compute counters | History retention |
| --- | --- | --- | --- | --- |
| `sparkling-sun-34139417` (prod) | **38** (production, development, 31 `release-restore-*`, `release-rehearsal-20261126`, `release-migration-rehearsal-20261125`, `release-predeployment-20261125`, `migrate-test-nickname` archived) | 72.4 MB | 192,796 CU-s (53.6 CU-h), 724,247 active s | 7 d |
| `odd-firefly-71205607` (dev) | 1 (`main`) | 50.7 MB | 75,332 CU-s | 1 d |
| `polished-wildflower-21678740` (team-compass, unrelated, not touched) | 4 | 33.4 MB | 21,358 CU-s | 1 d |

Estimated Neon bill now: compute about 53.6 + 20.9 + 5.9 = 80 CU-h at about $0.106/CU-h = **about $8**, plus storage
(root data plus branch deltas and 7 d history, order 0.5 to 2 GB at about $0.35/GB) **about $1 to $3**, so **about $10/month**
**(unverified; billing pages are not readable and the counters may cover a partial period)**.

### Prerequisites before a Free downgrade will be accepted (list only, nothing done)
Free limits recalled from memory, **verify in the console first**: 10 branches/project, 0.5 GB storage/project, 100
CU-h/project/month, max 2 CU, scale to zero after 5 min, history retention at most 6 h, 5 GB egress.
1. **Branch count.** prod has 38, so at least **28 must go**. Dependencies: `production` (protected, must stay), and
   `development` is only a dev copy (the Dev app has its own project `odd-firefly`). The 31 `release-restore-*`, the 3
   `release-*` rehearsal branches and `migrate-test-nickname` are **Production restore points** (copy-on-write
   snapshots of Production as it was before each release migration). Deleting them is irreversible. The pre-migration
   encrypted backup and the restore rehearsal (171 tables, 39,052 rows, 0 mismatches, commit `2d3ed808`) plus the local
   Production copy are the replacement. Keep up to 9 branches only if the owner wants a few recent restore points
   (e.g. the newest `release-restore-20261209-052651`).
2. **Storage.** Sum of branch logical sizes is 1.99 GB, mostly shared. After deleting branches the production project
   should be near 0.1 to 0.2 GB, but 7 d history retention counts against the 0.5 GB, so history must shrink to the
   Free maximum (6 h). This **discards the 7-day point-in-time restore window**.
3. **Compute settings.** Autoscaling max is 8 CU and suspend timeout 0 (never suspend). Both must be set to 2 CU max
   and the Free scale-to-zero before or at the downgrade.
4. **Sync dependencies.** Local to Neon applier (STATE D2) must run against the downgraded project; it needs the
   direct endpoint and must keep write volume inside 100 CU-h and the egress allowance.
5. **Other projects.** The plan is per organisation. `odd-firefly` and team-compass fit the Free limits (1 and 4
   branches, under 0.2 GB), but downgrading the org changes retention and compute for team-compass too (unrelated project,
   owner should be told). Dev databases are planned to move local per the brief.
6. Downgrade itself is a console/billing action; `neonctl` cannot change the plan.

## 3. Cloudflare (repo config only)
`FAILOVER_PROTOCOL.md` section 10 budgets the Workers Free plan: 1,440 cron runs/day plus 4,320 heartbeats plus visitors
(limit 100,000 Worker requests/day), DO about 5,800 requests/day and under 20,000 rows written/day (limit 100,000), CPU
under 10 ms per control call. Access is the Zero Trust Free plan; the tunnel is free. Expected Cloudflare cost: **$0**.
Risk: a traffic spike above 100,000 requests/day makes the Worker fail with errors on Free rather than bill. Not
verified live.

## 4. Monthly cost, now (estimate)

| Item | Now | Basis |
| --- | --- | --- |
| Cloud Run services | up to about $70 | 30-day billable instance time: rails 123.8 h, identity 122.6 h (mix of Level 3 and earlier configs, background traffic kept Rails warm). At Level 3 rates about $0.42/h plus $0.21/h gross, less the free tier, upper bound **(unverified prices)** |
| Cloud Run jobs | under $1 | about 2.7 instance-hours |
| Neon (Launch) | about $10 | section 2 |
| Artifact Registry | $0.58 | 6.34 GB |
| Secret Manager | $1.50 | 31 versions |
| Cloud Scheduler | $0.20 | 5 jobs |
| Logging, Storage, Build | about $0 | |
| Cloudflare | $0 | Free plan |
| **Total** | **about $80/month, dominated by Cloud Run** | |

## 5. Normal idle cost after the campaign (local primary, Cloud Run at zero)

Cloud Run services and jobs are zero while idle (request-based billing, min 0, no probes touch them). Remaining:
Neon Free $0 (after branch cleanup), Artifact Registry about $0.6 (or about $0.3 after cleanup), Secret Manager about
$1.5 (or $0 to $0.5 if secrets are consolidated to 6 active versions), Scheduler $0.20 (or $0 with 3 jobs; paused
jobs still count), logging and storage about $0, Cloudflare $0. **Idle total: about $2 to $2.5/month.**
Scheduled jobs must stop invoking Cloud Run while local is primary (job ownership design in the protocol), otherwise
fx (hourly) and identity-retention (hourly) keep waking Cloud Run jobs and, through them, Neon.

Unavoidable recurring costs: Artifact Registry storage for the standby images, active Secret Manager versions above 6,
Cloud Scheduler jobs above 3 (if kept), the domain/registrar (outside this audit), the Mac's electricity and internet.

## 6. Failover cost (request-based, max 1 instance per service)

Assumed Tier 1 list prices **(unverified)**: $0.000024 per vCPU-second, $0.0000025 per GiB-second, $0.40 per million
requests; free tier 180,000 vCPU-s, 360,000 GiB-s, 2 M requests per month (shared across all services in the billing
account, so one month's allowance is consumed first).

| Service | Per second busy | Per hour fully busy |
| --- | --- | --- |
| Rails 8 vCPU/16 GiB | 8 x 24e-6 + 16 x 2.5e-6 = $0.000232 | **$0.835** |
| Identity 2 vCPU/4 GiB | 2 x 24e-6 + 4 x 2.5e-6 = $0.000058 | **$0.209** |
| Both | $0.00029 | **$1.04** |

Worst case with both instances billed all the time: **$1.04/hour, $25/day, $175/week**, less up to about $5 of free
allowance. Request-based billing only charges while a request is in flight (plus startup), and one instance serves 40
concurrent requests, so a low-traffic personal app is realistically 5 to 20 percent busy: **about $0.05 to $0.20 per
hour, $1.2 to $5 per day, $9 to $35 per week**. Add Neon Free compute (inside 100 CU-h) and about $0 egress. Failover
cold start is longer with boost off (not yet measured).

## 7. What could cause unexpected charges
1. Anything that wakes Cloud Run while local is healthy: hourly Scheduler jobs, uptime probes, the Worker legacy mode
   (when `RAILS_PRIMARY_ORIGIN` is unset the Worker proxies everything to Cloud Run), crawlers on the direct run.app URLs.
2. Failover stuck on (flapping or a Mac that stays down for weeks): up to $175/week worst case, no budget alert exists.
3. Neon Free overage is not billed (writes stop or compute is blocked), but a failed downgrade leaves Launch usage
   billing running. A sync loop or logical slot that never advances grows WAL and storage (a local slot that is not
   consumed bloats the Mac, a Neon one counts against 0.5 GB).
4. Artifact Registry growth: every release adds about 200 MB per image; currently 14 digests/week.
5. Secret Manager versions added per rotation, Scheduler job count, and `generativelanguage` API keys (per-call
   billing, not tied to Cloud Run).
6. No budget: the Budgets API is disabled and the account has no permission on the billing account. Recommended (owner,
   free): enable `billingbudgets.googleapis.com` and create a budget with alert thresholds (e.g. $10, $25, $50) by email.
7. Quota note: the 20 vCPU/40 GiB regional quota caps the maximum failover rate at the figures above.

## 8. Proposed Artifact Registry cleanup policy (not applied)

Must keep: every digest referenced by a serving revision or a job (prod-rails `37917ba7...` is not necessarily the
serving one; resolve at apply time with `gcloud run services/jobs describe`), the Level 3 rollback digests
(`rails@sha256:b3b77361...` for revisions `-00039-wey`/`-00036-yec`, `identity@sha256:1d280cbe...` for `-00028-vim`/
`-00024-giw`), and the last 5 releases per image. Cleanup policies match by tag/age/count, not by revision, so protect
digests first by tagging them (tags are commit shas already; add `serving-rails`, `serving-identity`, `rollback-l3`).

```json
[
  {"name": "keep-protected-tags", "action": {"type": "Keep"},
   "condition": {"tagState": "tagged", "tagPrefixes": ["serving-", "rollback-"]}},
  {"name": "keep-last-5-per-package", "action": {"type": "Keep"},
   "mostRecentVersions": {"keepCount": 5}},
  {"name": "delete-older-than-14d", "action": {"type": "Delete"},
   "condition": {"olderThan": "1209600s"}}
]
```
Apply with `gcloud artifacts repositories set-cleanup-policies billie-images --location us-east5 --policy=FILE --dry-run`
first. Cloud Run jobs also pin digests (fx and privacy-retention `rails@sha256:f307e15d...`, insight-outcomes
`c8e48ca4...`, command-retention `0254c2e0...`, identity-retention `5f0e7875...`, benchmark `0b3d3185...`); tag these too,
or the policy will delete images a job still needs. Expected result: 58 digests to about 15 to 20, about 2 GB, cost
under $0.20/month. Savings are small ($0.4/month); the main benefit is a bounded repository.
