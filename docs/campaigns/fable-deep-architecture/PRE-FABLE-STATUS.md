# Pre-Fable status

Maintained by `claude-b2962c5e-coord3` (Sonnet 5.5). Pass 2 refreshed the dashboard at 13:58 CST (HEAD `824f9c7d`); the sections below are from pass 1 (13:10 CST, HEAD `7ca7b6fd`), 96 commits ahead of `origin/main`, 0 behind.
Tree: about 304 modified or untracked paths (Fable WIP, uncommitted).

## Parallel execution dashboard (pass 2, 13:58 CST, HEAD `824f9c7d`)

- Running by evidence (claims and commits since 13:05): `vl2` (verification, commits at 13:07 to 13:55), `handoff` (55b524a8), `oos` / `oos-a` / `oos-b` (out-of-scope-item agents; 31 claims), `ws12-a`, `ws06-x` (first `-x` helper), WS01 sub-lead (75fd0e8d, be2877cf, f9408598, 52f89e97), WS02+07, WS03+05, WS06+10, WS09+11 sub-leads (commits 13:22 to 13:55), a LOW agent (03f9ba9e, 5e72e57b, 22488a4f). Pass-1 labels `ws03-a`, `ws11-a`, `ws09-a` no longer or barely hold claims. 50 test processes (ruby, pytest, vitest, cargo) were live at 13:57.
- Models: Fable 0 (paused). Opus: lead, 6 sub-leads, vl2, handoff and their helpers; Sonnet: coord3, oos and LOW agents likely; models of helpers cannot be read from claims.
- Commits since pass 1 (`a0ad5590`): 37, by workstream:
  - WS01: `75fd0e8d` (F1), `37ab112d` (N-SEC-1), `be2877cf` (record), `f9408598`, `52f89e97` (PWA-215, 217)
  - WS02/07: `decf7c89` (PWA-199), `47ac267f` (PWA-030), `824f9c7d` (PWA-018, index migration 110000)
  - WS03: `07b83a2c` (N-AI-2 command retry), `3fe826e7` (migration0038 test)
  - WS04: `66285ae4` (email sign-up verified by the starting client)
  - WS09: `f1e44cc2` (PWA-183). WS10: `4599f1d8` (privacy-policy proposal only, not a fix), `5a135c29` (N-PERF-4 streaming)
  - WS11: `3d1818f9`, `53de9713`. WS12: `4ffe8524`, `f179bed5` (O6), `3975e550`, `da04d69f`, `f5c7a77e`, `5f7d0016`, `85fe44a1`
  - Cross-tenant sweep `15efc62d` (PWA-116). LOW: `03f9ba9e`, `5e72e57b`, `22488a4f`
  - Verification: `93bf11ed`, `7c62d835`, `93213678`, `d7940c55`, `ccaee9fd`, `81991a6b`. Records: `2ccb1937`, `4db288e6`, `55b524a8`
- Verification result so far: VL2-1, `03f9ba9e` regresses over-long date params into a 500 (reproduction attached; needs a repair by the LOW or WS07 agent); OCR browser test residual `railsBrowser.real.test.ts` (30 s hook default).
- Claims: about 360 across 22 labels. Biggest: ws07 68, ws04 64, ws09 28, ws12 25, ws10 25, ws06 22, oos 20, ws02 19, ws03 17.
- Resource contention (13:57): **load averages 39.7 / 47.3 / 59.1 on 12 cores (above the 20 threshold, sustained for 50 minutes)**, swap 4405 of 6144 MB used (72%, down from 78%), 50 test processes, 3 entries in `.test-slots`. Written at the top of CONFLICT-REGISTER.md.
- Remaining Fable assignments: 26 requires-Fable registry items (one reclassified); see FABLE-HANDOFF.md for the lead's split.

## Agents

| Role | Label | Model | State |
| --- | --- | --- | --- |
| Lead | `claude-b2962c5e` | Opus 5.5 | active (6 claims: campaign records) |
| Triage x6 (WS01+04, 02+07, 03+05, 06+10, 09+11, 08+12) | use the `claude-b2962c5e-wsNN` labels | Opus | launched per the lead's brief; their own commits so far: none yet visible (0 commits since `7ca7b6fd`) |
| Verification lead | `claude-b2962c5e-vl` | Opus | 2 claims (VERIFICATION-REPORT.md; PRE-FABLE-VERIFICATION.md expected) |
| Handoff | not yet claiming | Opus | FABLE-HANDOFF.md, FABLE-TASK-REGISTRY.json expected |
| Coordination | `claude-b2962c5e-coord3` | Sonnet 5.5 | this file, CONFLICT-REGISTER.md, TASK-REGISTRY.json |
| Fable workstream agents (12) and helpers | `-ws01` to `-ws12`, `-ws03-a`, `-ws03-b`, `-ws09-a`, `-ws11-a` | Fable | stopped 12:55 CST (usage limit); claims remain, work uncommitted |

Whether a triage agent is running cannot be read from claims alone; the lead's launch list is authoritative.

## Claims per label (ops/main-commit.sh claims, 13:05 CST; all dated 12:03 to 12:41)

ws04 86, ws07 68, ws09 28, ws10 23, ws01 21, ws06 20, ws12 19, ws02 19, ws11 18, ws03 17, ws05 13, ws03-a 12, ws08 11, ws11-a 7, lead 6, ws03-b 4, ws09-a 2, vl 2. Total about 377.

Hotspots (all held since 12:03 to 12:41, so 25 to 60+ minutes; the holders are paused):

- `clients/universal/src-tauri/migrations`: ws03-a (since 12:31). `0039_settlement_reversal_memory.sql` untracked; 0038 is the last committed.
- `clients/universal/src/services/store.ts`: ws03-a (12:38)
- `app/controllers/finance/base_controller.rb`: ws11-a (12:41)
- `app/controllers/client_api/v1/finance_controller.rb`: ws04 (12:10, the longest hold; blocks WS03, WS05)
- `services/identity-api/identity_api/main.py`: ws01 (12:07); `app.py` / `conftest.py`: not claimed
- `db/schema.rb`: not claimed. Two untracked Rails migrations wait for it: `20261210020000_create_finance_journal_outbox.rb` (WS02) and `20261210070000_add_lifecycle_memory_to_settlement_allocations.rb` (WS07). No duplicate timestamps or numbers.

Hygiene: no doubled-prefix labels (`claude-b2962c5e-claude-...`) found. Untracked files without a claim are listed in CONFLICT-REGISTER.md (Reconciliation status and Pass 4).

## Commits since 468f69e1 (46 commits, 7ca7b6fd back to 8948051d), by workstream

- WS01: none. WS02: `43c23437` (record). WS03: `6d2c30c5`, `8eddaf10`, `9374bb23`, `9e606b77`, `65318669`, `40a2b4b3`, `11fa2dfc`, `24d730d0` (WS05 record), `edb8014c` (WS07 record)
- WS04: `42806550`, `e6dd964e`, `81eb249d`, `e681a454` (O8 columns)
- WS06: `6eef3936`, `6d2c30c5`. WS07: `01fb7026`, `bbb441dc`, `aec92d62`, `94830659`, `edb8014c`
- WS09: `c0ebef3c`. WS10: `dd903ea9`, `7fac0627`. WS11: `03be4dcc`, `80f71fd9`. WS08: none
- WS12: `6118abb6`, `fe2b88b8`, `b7f12f57`, `36dc80ac`, `f888d8ad`, `32626c1c`, `adafea7e`, `24e2a292`, `0ed47870`, `8973e637`, `3177d9e4`, `0231d67c`
- Campaign records: `8948051d`, `caa094f4`, `40f795cb`, `9a00fd37`, `dcbeec4d`, `e087fe70`, `350aa69a`, `bc152e6b`, `7ca7b6fd`

## Task registry (class from the pre-Fable pass; field `pre_fable` per task)

Pass 2: fixed-earlier 42, fixed-here 30, superseded (checked clean, refuted, info) 74, needs-investigation 88, requires-Fable 26, requires-owner 3, blocked-by-other-campaign 7, confirmed-for-immediate-repair 0. 270 findings plus the index entry. The classification is mechanical (commit subjects, registry status, workstream design split); nothing was re-verified against code, so needs-investigation and requires-Fable are defaults, not findings. The triage agents should promote items to confirmed-for-immediate-repair when they verify them.

## Open blockers

1. C-14: `finance_controller.rb` held by paused ws04; WS03/WS05 need it. Needs the WS01+04 triage agent to commit or release.
2. C-13: `db/schema.rb` unclaimed; the WS02 and WS07 migrations must be committed with their schema.rb update by their triage agents (WS02+07 agent), WS02 first (`020000`).
3. Hotspot claims by paused Fable labels (see above) remain until the matching triage agent commits or releases them.
4. Reconciliation with the Production Mac is owner-only (see CONFLICT-REGISTER.md).
