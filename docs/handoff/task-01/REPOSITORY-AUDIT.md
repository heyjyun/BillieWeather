# Repository audit for Task 01 (2026-12-08)

State of the repository, toolchain and environments when Task 01 preparation ended. The detail lives in the sibling
documents; this file is the map. VERIFIED = command output or code read this session; ASSUMPTION = not proven.

## 1. Code base (VERIFIED, `main`)

| Area | Size | Where |
| --- | --- | --- |
| Rails finance services | 225 files (475 under `app/services`) | `app/services/finance/**` |
| Finance models / controllers | 101 / 75 files; client API v1: 36 controllers | `app/models/finance`, `app/controllers/finance`, `app/controllers/client_api/v1` |
| Schema | 165 tables (96 `finance_*`), 249 FKs, 272 CHECKs, 576 indexes, 0 triggers | `db/schema.rb` (version `2026_12_06_010000`), 235 migrations |
| Device client | Tauri + SQLite, 37 migrations, 195 triggers | `clients/universal`, `clients/universal/src-tauri/migrations` |
| Shared TypeScript | `finance-core` (amounts, importer, universal schema v1, docintel), `reporting`, `billie-commands`, `nl-action-*`, `tax-knowledge`, `shared-types`, `design-tokens` | `packages/*` |
| Tests | Rails unit/integration/system, `test/performance` (budgets, page benchmark, synthetic ledger L1-L4), `test/consistency` (new, Task 01 scenarios and oracle) | `test/**` |

## 2. Where to read

| Question | Document |
| --- | --- |
| What writes money, and which writes bypass callbacks or `updated_at` | FINANCIAL-MUTATION-INVENTORY.md (§1 bypass table, §2 change signals) |
| What computes money, duplicates, stored derived data | FINANCIAL-CALCULATION-INVENTORY.md (§13, §14, §19) |
| Tables, constraints, locking, caching, versioning, risks R1-R15 | DATABASE-ARCHITECTURE-INVENTORY.md |
| Statement models, parsers, OCR contracts, provenance, canonical-format inputs | STATEMENT-DATA-INVENTORY.md |
| Other campaigns and overlaps | CROSS-CAMPAIGN-DEPENDENCIES.md, ../CROSS_CAMPAIGN_COORDINATION.md |
| Test env, suite results, query pipeline and PgBouncer | PERFORMANCE-CLOSURE.md |
| Scenarios, oracle, how to run | TEST-INFRASTRUCTURE.md |
| Benchmarks and calculator baselines | BASELINE-BENCHMARKS.md |
| Open design problems | FABLE-ESCALATION-QUEUE.md |
| Start here | TASK-01-HANDOFF.md |

Earlier campaign documents reused: `docs/operations/PERFORMANCE_ARCHITECTURE.md`,
`docs/operations/PERFORMANCE_2026-12-06.md`, `docs/architecture/ocr/DOCUMENT_INTELLIGENCE.md`,
`docs/dual-mac/*` (environment rules).

## 3. Toolchain on this Mac mini (VERIFIED)

| Tool | State | Use |
| --- | --- | --- |
| Ruby 4.0.10, Bundler 4.0.24 | installed through mise (`mise.toml`); system Ruby 2.6 is on PATH by default | `eval "$(mise env -s bash)"` before Rails commands |
| Node 24.15.0 (`.node-version`) + Yarn 4.2.2 (`packageManager`) | Homebrew Node 26 is first on PATH and has no corepack, which was the cause of "Yarn not found" | `mise exec node@24.15.0 -- corepack yarn ...` |
| Redis | installed 2026-12-08 with Homebrew; no service running | start a private instance on a free port for tests |
| PostgreSQL 18 | Homebrew `postgresql@18` | scratch clusters per run (commands in PERFORMANCE-CLOSURE §1) |
| PgBouncer 1.26.1 | installed for the local transaction-pooling check | PERFORMANCE-CLOSURE §5 |
| gcloud | not installed (reported by session billieweather-f9) | Production deploy not possible from this Mac |

## 4. Environments (VERIFIED with `ops/dev-update.sh status`, `git config`)

- **Development is not running on this Mac:**
  - Dev.app is not installed; :3000 and :8100 are down.
  - The launchd tick agent is not loaded, and the commit trigger is off because `core.hooksPath` is unset. As a result
    the main-only hooks (`pre-commit`, `reference-transaction`) are also not enforced in this clone.
  - `.env.local` is absent, so there are no Neon `development` credentials.
  - The bootstrap script `ops/bootstrap-mac-mini.sh` has evidently not been run here (ASSUMPTION from the missing
    pieces).
- **Production:** not touched by this campaign.

## 5. Git (VERIFIED)

- `main` only in this checkout. Five owner-authorized worktrees exist for other campaigns:
  - `fie-v2`, `fie-v2-baie`, `fie-v2-eval` and `fie-v2-forecast`;
  - `ocr-stage-h2`, in `BillieWeather-ocr-h1`.
  
  All are clean, and `merge-tree` against `main` is clean (CROSS-CAMPAIGN-DEPENDENCIES §1).
- Unpushed commits: 36 at the time of writing, nothing pushed by this campaign. Push and Production deploy belong to
  session `billieweather-f9`, which reports owner authorization (not verified here).
- Identity: 24 earlier unpushed commits carried `HelloWorld <helloworld@MacMini16s-Mac-Mini.local>`.
  - Mapped to the project identity `heyjyun` by `.mailmap` (bb2fd343), without rewriting history.
  - The repository-local `user.name` / `user.email` now carry the project identity, so commits since then are correct.
