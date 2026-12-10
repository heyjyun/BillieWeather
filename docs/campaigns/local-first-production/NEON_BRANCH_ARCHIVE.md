# Neon branch archive and Free downgrade readiness (2026-12-09)

Workstream `claude-582ff47d-neonbranches`. Project `sparkling-sun-34139417` (Production). No secrets appear here.
`production` was never touched. The plan was not changed.

## 1. Dependency check
- Repo (excluding `.git`) and `~/.billieweather-dev`: the candidate names and ids appear only in historical docs
  (releases, audits, handoffs, COST_AUDIT, INVENTORY, LIVE_STATE). No code, script, env file or config references them.
  `ops/release_db.py` creates `release-restore-<UTC stamp>` branches by name at release time and does not read old ones.
  One historic doc cites `br-weathered-mountain-bdkwhoqv` (release-restore-20261130-201311) as a restore point; it is kept.
- Compute endpoints: read_write endpoints existed on `development`, `migrate-test-nickname`, `release-rehearsal-20261126`,
  `release-migration-rehearsal-20261125` (all idle) and `production`. Deleting a branch removes its endpoint.
- Parent links: every `release-restore-*`, `release-predeployment-*`, `release-rehearsal-*`, `migrate-test-*` branch has parent
  `production`. `release-migration-rehearsal-20261125` is a child of `release-predeployment-20261125`; both were deleted, child first.
  `development` has no parent. No kept branch depends on a deleted one.
- The Dev app uses project odd-firefly-71205607, not these branches.

## 2. Dumps
Method: read-only connection (`default_transaction_read_only=on`) to a temporary read_only compute, `pg_dump -Fc --no-owner --no-acl`
of `neondb`, piped to `gpg --encrypt` (backup key from `~/.billieweather-backup/config`); no plaintext on disk. Local files:
`~/BillieWeather-Backups/production/neon-branches/<branch>.dump.gpg` (dir 0700, files 0600) plus `.sha256` sidecar of the ciphertext.
Offsite copies: `gs://billieweather-prod-backups-offsite-575127624994/neon-branches/` (uploaded with `--no-clobber`, downloaded back,
sha256 equals local and sidecar for all 5). All 5 decrypt into `pg_restore -l` (TOC lists every table). Full restores into a scratch
PG18 cluster (unix socket, port 55601, deleted afterwards) with exact per-table row counts equal to the branch for all 4 tested
(oldest, a middle one, the newest candidate, plus the child rehearsal); the 5th (predeployment) passed the TOC check.
The temporary read_only computes created for the dumps were deleted again.

## 3. Branches deleted (5) and manifest
| Branch id | Name | Created (UTC) | Tables | Ciphertext sha256 |
| --- | --- | --- | --- | --- |
| br-crimson-dawn-bdu62tg4 | migrate-test-nickname | 2026-11-09 00:50 | 34 | 69161d88fea4bd3bce04f4e7b92ab3eb5952b827e3e4de3fc0d9ab33ddbdb489 |
| br-long-sunset-bdep0spa | release-predeployment-20261125 | 2026-11-26 01:08 | 61 | f2a9d6aa56ea9cbf959f0f6ebd365e8bcc61a0c2c5424d9a1460481d0040aa8d |
| br-nameless-hill-bdifrwgl | release-migration-rehearsal-20261125 | 2026-11-26 01:08 | 61 | a9ddd606ad202ac23bb3c20a6b8397783471b33417cc2617b617ae8d9f810928 |
| br-green-tree-bdltws96 | release-rehearsal-20261126 | 2026-11-26 11:17 | 65 | ab1905814d32e96f6ba8949ef154eabd3ae3de29b353d39447bffd59242f266a |
| br-curly-star-bdeahw0b | release-restore-20261129-081246 | 2026-11-29 08:12 | 61 | 54ce189a8953a8f8e4d1a8f76fc3c594cce6bf97c177b8d062a8fb6f20d1496f |

Dump path for each: `~/BillieWeather-Backups/production/neon-branches/<name>.dump.gpg`. Project now has 33 branches.

## 4. Branches kept (33)
`production`, `development`, newest `release-restore-20261209-052651`, and **29 older `release-restore-*`
(20261130-201311 through 20261206-235935) that could NOT be dumped**: the branch `neondb_owner` password returned by the Neon API
is rejected by those branches' computes (password authentication failed; branches from 2026-11-29 and earlier authenticate, later ones
do not, consistent with an owner password rotation). The only fix would be `neonctl roles reset-password` on each branch, which the
session's permission classifier refused, and using the Production credential on them was not attempted. Rule applied: no verified dump, no
deletion. To finish, the owner can authorize `neonctl roles reset-password neondb_owner --branch <id>` on those non-production
branches (it changes only that branch's role), or decide the encrypted pre-migration backup and the daily backups are sufficient
and delete them without per-branch dumps.

## 5. Free downgrade readiness
Limits below are from memory and the project settings that could be read; confirm them on the console plan page before acting.

| Check | Production project | odd-firefly (Dev) | team-compass |
| --- | --- | --- | --- |
| Branches (Free 10) | 33 now; 3 after the 30 restore branches go (fits), 2 + 1 restore | 1 (fits) | 4 (fits) |
| Logical size (Free 0.5 GB per project) | about 72 MB default branch, plus history | about 51 MB | about 33 MB |
| History retention (Free max 6 h) | 7 d now, must drop | 1 d, must drop | 1 d, must drop |
| Compute (Free 2 CU max, 100 CU-h, scale to zero) | max 8 CU, suspend never, active about 215 h; 205,710 CU-s counted | max 1 CU, 5 min suspend | 1 CU, suspend never (about 730 h active/month = 183 CU-h at 0.25 min, 730 CU-h at 1 CU if it stays on) |
| Network (Free 5 GB) | 1.57 GB lifetime | 0.14 GB | 0.22 GB |

Release tooling: `ops/release_db.py` creates a new `release-restore-<stamp>` branch per release and never prunes. Under a 10-branch
limit the create step fails after about 7 releases (3 fixed branches). It needs a prune step (keep newest 5, with an encrypted dump
before deletion) before it runs on Free.

**Decision: NO-GO now.**
1. 33 branches exceed 10 (29 restore branches still need dumps or an owner decision to drop).
2. Production still serves from Cloud Run on an 8 CU endpoint that never suspends; Free would cap it at 2 CU with scale to zero and 6 h
   history, losing the 7-day point-in-time window.
3. team-compass shares the organization: it would lose its never-suspend setting and its 1 d retention, so the owner must accept that
   (its 4 branches and 33 MB fit).
4. The downgrade itself is console-only; a failed downgrade leaves Launch billing on.

GO conditions: cutover finished and Neon is only a standby; branches at 10 or fewer; `release_db.py` prune added.
Exact owner console steps when GO: (a) Neon console, project `sparkling-sun-34139417` Settings: set history retention to 6 h (or the
Free maximum), compute max 2 CU, scale to zero 5 min, repeat for `odd-firefly-71205607` and `polished-wildflower-21678740` if the
console demands it; (b) confirm Branches shows 10 or fewer; (c) Organization Billing: change plan Launch to Free and read the
confirmation; (d) afterwards run `ops/release_db.py` preflight and a production `SELECT 1` through the sync path to verify.
