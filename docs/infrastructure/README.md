# BillieWeather infrastructure: audit and two-environment architecture (2026-11-29)

Audited 2026-11-30 04:00–04:45 UTC from the MacBook, using read-only Neon and Render API calls unless a
change is listed under "Changes made". Companion documents: [BACKUP_AND_RECOVERY.md](BACKUP_AND_RECOVERY.md),
[PYTHON_MIGRATION_DB_CONTRACT.md](PYTHON_MIGRATION_DB_CONTRACT.md), and the existing
[../dual-mac/DATABASE_ISOLATION.md](../dual-mac/DATABASE_ISOLATION.md).

## 1. Inventory

### Neon (organization `org-orange-rain-26763420`, plan **Launch**, region aws-us-east-2, PostgreSQL 18)

| Resource | ID | Environment / purpose | Real user data? | Last active | Decision |
| --- | --- | --- | --- | --- | --- |
| Project **BillieWeather** | `sparkling-sun-34139417` | Production | yes (currently 0 users, see note) | now | **retain** |
| ├ branch `production` (default) | `br-damp-sea-bd1swyfw` / `ep-raspy-sound-bdlg3br7` | Production: Rails `public`, Identity `identity`, marker `billie_release` | yes | now | **retain**, now protected |
| ├ branch `release-restore-20261129-081246` | `br-curly-star-bdeahw0b` (no compute) | pre-migration restore point of the 11-29 release | 0 users | 11-29 08:13 | retain until the next release is accepted, then remove |
| ├ branch `release-rehearsal-20261126` | `br-green-tree-bdltws96` / `ep-rough-firefly-bdp8zy70` | G1 rehearsal copy of Production | **yes: users 2 and 8** (deleted from Production on 11-28 at the owner's request) | 11-26 11:29 | propose removal |
| ├ branch `release-predeployment-20261125` | `br-long-sunset-bdep0spa` (no compute) | 11-25 pre-deploy copy | probably user 2 | 11-26 01:13 | propose removal (after its child) |
| ├ branch `release-migration-rehearsal-20261125` | `br-nameless-hill-bdifrwgl` / `ep-empty-mountain-bdq8pusb` | child of the above | **yes: user 2** | 11-26 11:14 | propose removal |
| ├ branch `migrate-test-nickname` (archived) | `br-crimson-dawn-bdu62tg4` / `ep-orange-surf-bd45f5va` | old QA test, 11-09 copy | no users yet then | 11-26 11:14 | propose removal |
| └ branch `development` (root) | `br-tiny-cherry-bdqrn2ge` / `ep-cold-brook-bdbbvbj4` | former Development branch, superseded 11-26 | synthetic | 11-26 12:32 | propose removal |
| Project **BillieWeather Development** | `odd-firefly-71205607` | Development | synthetic only | now | **retain** |
| └ branch `main` (default) | `br-tiny-brook-besd7lsc` / `ep-old-surf-be0dnct5`, db `billieweather_development`, role `billie_development_owner` | Dev Web, Dev app, Dev Identity, all agents | synthetic | now | **retain** |

There is no separate Identity project: Identity uses the `identity` schema in the same database per
environment (Production `neondb`, Development `billieweather_development`), with its own migration history
and the least-privilege role `billie_identity_runtime` in Production. Nothing to merge or split.

**Production has 0 users.** This is intended, not data loss: on 2026-11-28 10:23Z a Codex session ran the
owner-authorized "Production User Data Reset" (report: `ReleaseVerification/2026-11-28-production-user-reset.txt`).
Copies of the deleted accounts still exist in the three rehearsal branches above and in the encrypted
11-25 dump `~/Library/Application Support/BillieWeather/ReleaseRecovery/2026-11-25-38cf720/` (its key file sits in
the same folder). That conflicts with the owner's request for permanent deletion; see the cleanup proposal.

Production roles: `neondb_owner` (owner, migrations), `billie_rails_runtime` (Render runtime),
`billie_identity_runtime` (Identity runtime). Migration history: Production 172 Rails + 2 Identity;
Development 178 Rails (all up). The 6 newer migrations (`20261129100000`…`20261129210000`, AI runtime and FX)
are held back from Production until the owner reviews the AI runtime (release note 2026-11-29).

### Render (workspace "My Workspace")

| Service | ID | Plan / region | Purpose | Decision |
| --- | --- | --- | --- | --- |
| `web` | `srv-dbngjbrrjlhs738oms5g` | **free / oregon**, Auto-Deploy off, start `./bin/render-start.sh`, health `/up` | Production Rails API until the Cloud Run cutover; since then a preserved fallback that public traffic never reaches (2026-12-05: Production is Cloud Run behind `billie-prod-edge`) | retain (see stability notes) |
| `redis` (Key Value) | `red-dbngj83rjlhs738omi80` | free, persistence off | Production Rails cache/jobs | retain |
| env group `settings` | `evg-dbngj83rjlhs738omi6g` | | `BILLIE_SECRET_KEY_BASE`, `SECRET_KEY_BASE` (rollback fence), `HIDE_THINGS` | retain |
| `FinRx`, `jyunzhou` static sites | `srv-dbd3kug…`, `srv-db9b55v…` | free | unrelated projects | out of scope |

`web` env names: `BILLIE_DB_ENV/HOST/NAME/TARGET_ID`, `BILLIE_MODULE_SYNC`, `DATABASE_URL` (runtime role, pooler,
verify-full), `RAILS_ENV`, `RAILS_MAX_THREADS`, `REDIS_URL`, `WEB_CONCURRENCY`. There is no hosted Identity service yet
(blocked on Postmark).

### Local (MacBook)

| Resource | Purpose | Data | Decision |
| --- | --- | --- | --- |
| Homebrew PostgreSQL 18, 127.0.0.1:5432 | Rails test DB `untitled_application_test_billieweather`, Identity test DBs, ad-hoc test DBs (`billieweather_*_test`, `billieweather_synthetic_dev`, …) | synthetic | retain; ad-hoc DBs can be dropped by their owners |
| Disposable clusters `/tmp/billie-roadmap.*` | `bin/billie-local`, `release_db.py` rehearse/verify | synthetic or a backup copy, deleted on exit | none running now |
| Dev services (tmux `billie-rails` :3000, `billie-id` :8100) | Development, managed by `ops/dev-update.sh` | → Neon Development only (marker-verified) | retain |
| Stable app SQLite `~/Library/Application Support/com.billieweather.client/` | the owner's Stable ledger | owner's | never touched |
| `~/BillieWeather-Backups/production/` | release-gate dumps (unencrypted, 0600) + `daily/` | Production copies (0 users) | retain under the 30-day policy |
| launchd `com.billieweather.dev-update`, `…claude-resume`, **`com.billieweather.prod-backup` (new)** | Dev updates, agent recovery, daily backup | | retain |

GitHub: `main` only. Workflows "Main CI (prod)" (failing since 11-29: one system test and two Standard Ruby
offences, none database-related), "Universal client" and "Identity API and security audits" (passing). No workflow
deploys; Render Auto-Deploy is off.

## 2. Final architecture (two persistent environments)

```
              Production (Neon sparkling-sun-34139417)          Development (Neon odd-firefly-71205607)
              branch production — protected, always-on          branch main — scale to zero after 5 min
              0.25–2 CU, 7-day PITR, daily verified backup      0.25–1 CU, 1-day PITR
                      ▲ runtime roles only                              ▲ billie_development_owner
   Render web (Rails) ┘  Identity (pending)          Dev Rails :3000, Dev Identity :8100, Dev app, agents
   Stable app → https://web-68wd.onrender.com only    (release-build refuses loopback / Dev origins)
   Tests: local PostgreSQL test DB or disposable socket-only clusters — never Neon.
```

Isolation is enforced in code, not by convention: the `billie_release.target` marker plus `BILLIE_DB_ENV/HOST/NAME/TARGET_ID`
pins are checked at Rails and Identity start-up; dev/test refuse the Production endpoint; `ops/release-build.sh` and
`ops/install-stable.sh` accept only the origins in `ops/release-targets.env`; `bin/billie-dev-db` allows only
non-destructive tasks; Production migrations run only through `ops/release.sh` gates. These guards are language-neutral
(PostgreSQL marker + env pins), so a Python backend reuses them (see the Python contract doc).

Temporary cloud staging (only for real-cloud, HTTPS, auth, cross-device sync or production-like connectivity checks):
create a branch named `tmp-<purpose>-<yyyymmdd>` **in the Development project**, with an expiry
(`neon branches create --project-id odd-firefly-71205607 --name … --expires-at <+72h RFC3339>`), synthetic data only,
and delete it when the check ends. A staging copy of Production data needs the owner's explicit approval each time,
expires within 72 h, and gets its roles re-hardened (Neon re-creates runtime roles as privileged on child branches).

## 3. Changes made in this pass

| Change | Before → after | Reversible |
| --- | --- | --- |
| Development compute `ep-old-surf-be0dnct5` | 0.25–8 CU, default suspend → **0.25–1 CU, suspend 300 s** | yes |
| Development project history + default compute | 6 h → **1 day**; defaults 0.25–1 CU, 300 s | yes |
| Production compute `ep-raspy-sound-bdlg3br7` | 0.25–8 CU, scale to zero → **0.25–2 CU, scale to zero disabled (always on)** | yes |
| Production project history | 6 h → **7 days** (the Launch maximum) | yes |
| Production branch `production` | unprotected → **protected** (cannot be deleted or reset; child branches get new role passwords) | yes |
| Daily backup | none → `ops/backup-daily.sh` + launchd `com.billieweather.prod-backup`, verified by full restore | `ops/backup-daily.sh uninstall-agent` |

Not changed (needs the owner): the $50 spending notification (the API call was refused by this session's permission
policy), the backup encryption key, Render plan/region, any deletion.

## 4. Neon configuration status

| Setting | Production | Development |
| --- | --- | --- |
| Autoscaling | ✅ 0.25–2 CU | ✅ 0.25–1 CU |
| Scale to zero | ✅ disabled (`suspend_timeout_seconds = -1`, compute active) | ✅ enabled, 5 min |
| Restore window | ✅ 7 days | ✅ 1 day (configurable per project) |
| Branch protection | ✅ `production` protected | n/a |
| Least-privilege runtime role | ✅ `billie_rails_runtime`, `billie_identity_runtime`; migrations by `neondb_owner` only | Dev uses its owner role (synthetic data) |
| Spending notification $50 | ⏳ owner (Console) | org-wide, same setting |

## 5. Cleanup proposal (nothing deleted; awaiting owner approval)

| Resource | Why remove | Last used | Dependencies | Data | Recovery after removal | Saving |
| --- | --- | --- | --- | --- | --- | --- |
| `release-rehearsal-20261126` `br-green-tree-bdltws96` (+ compute) | G1 rehearsal is complete; **holds the accounts the owner ordered deleted** | 11-26 | creds in `~/.billieweather-release/rehearsal-20261126` (remove too) | users 2, 8 | none (by design) | < $0.10/mo storage |
| `release-migration-rehearsal-20261125` `br-nameless-hill-bdifrwgl` (+ compute) | superseded rehearsal; holds user 2 | 11-26 | child of `br-long-sunset` | user 2 | none | < $0.10/mo |
| `release-predeployment-20261125` `br-long-sunset-bdep0spa` | superseded; delete after its child | 11-26 | parent of `br-nameless-hill` | probably user 2 | none | < $0.10/mo |
| `migrate-test-nickname` `br-crimson-dawn-bdu62tg4` (archived) | old QA branch (QA decommissioned 11-28) | 11-26 | none | pre-user copy | none needed | ~0 |
| `development` `br-tiny-cherry-bdqrn2ge` (+ compute) in the **Production** project | superseded by the Development project; a root branch, so it also accrues restore history | 11-26 | none (no env file points at it) | synthetic | rebuild from migrations | < $0.20/mo |
| `ReleaseRecovery/2026-11-25-38cf720/postgres.dump.gpg` + key | holds user 2; its key sits beside it | 11-26 | none | user 2 | none | — |
| `release-restore-20261129-081246` | keep until the next Production release is accepted (PITR now covers 7 days) | 11-29 | release rollback plan | 0 users | — | ~0 |

Removing these saves cents per month at current size. The real reasons are privacy (honouring the 11-28 deletion)
and fewer branches that could be mistaken for Production. Order: `br-nameless-hill` → `br-long-sunset`, then the rest.

## 6. Database failure root causes and fixes

| # | Root cause (evidence) | Status |
| --- | --- | --- |
| 1 | Dev servers pointed at Production until 11-26; a real account was deleted there on 11-23 believing it was Development | fixed 11-26: separate project, marker + host/target pins, dev/test refuse the Production endpoint |
| 2 | A 6-hour restore window made that deletion (and the 11-28 reset) unrecoverable within hours | fixed: 7-day PITR + daily independent backups |
| 3 | Render deploys 63958b0/899241e failed: start-up guards required env pins, marker, runtime role and 12 migrations that were never provisioned | fixed 11-29 release (gated) |
| 4 | Neon re-creates SQL-made runtime roles as privileged on child/restored branches → fail-closed start-up on restored branches | documented step in every restore runbook |
| 5 | Migrations through the pooler lose session advisory locks | `bin/billie-dev-db` and release tooling use the direct endpoint |
| 6 | Schema drift Production 172 vs Development 178 | controlled: the 6 AI/FX migrations are deliberately held; the Production release gate rehearses migrations on a restored copy first |
| 7 | Cold starts compounding: Render free web sleeps when idle **and** Neon suspended → first request timed out (observed again today) | Neon side fixed (always-on). Render side needs a paid instance (owner decision) |
| 8 | Render in Oregon, Neon in Ohio: every query crosses the US (~50–70 ms RTT) | recommendation: move `web` to Ohio when it is re-created (owner decision) |
| 9 | Backups were access-controlled, not encrypted; no scheduled backup | daily verified job added; encryption waits for the owner's key |
| 10 | PostgreSQL refuses to start under launchd without a locale (found today) | fixed in `ops/backup-daily.sh` |

Connection pools: Render uses the Neon pooler (PgBouncer transaction mode), so pool exhaustion at Neon is unlikely at the
current size; Rails' pool follows `RAILS_MAX_THREADS`. Not audited in this pass (application workstreams): sync conflict
handling and duplicate-transaction protection, beyond the existing tests.

## 7. Estimated monthly cost (Launch pricing: $0.106/CU-hour, $0.35/GB-month storage, $0.20/GB-month restore history)

| Item | Estimate |
| --- | --- |
| Production compute, always on at 0.25 CU (730 h) | ≈ $19.35 (more only if load scales it up) |
| Development compute, 0.25 CU while in use (scale to zero after 5 min) | ≈ $2–19, depending on how long Dev servers keep it awake |
| Storage + restore history (< 0.5 GB in total) | < $0.50 |
| Render `web` + `redis` (free) | $0 |
| **Total** | **≈ $22–40**, under the $50 notification |
