# Pre-Fable status

Maintained by `claude-b2962c5e-coord3` (Sonnet 5.5). Pass 1: 2026-12-10 13:10 CST, HEAD `7ca7b6fd`, 96 commits ahead of `origin/main`, 0 behind.
Tree: about 304 modified or untracked paths (Fable WIP, uncommitted).

## Parallel execution dashboard (pass 1, 13:10 CST, HEAD `a6306a4c`)

- Agents launched: 12 Fable workstream agents plus 4 Fable helpers (ws03-a, ws03-b, ws09-a, ws11-a) and Fable coordinators/verifier, all stopped 12:55; pre-Fable: lead (Opus), 6 triage sub-leads, verification lead (`vl`, and a `vl2` claim now), handoff agent, coordination (this, Sonnet). Peak Fable concurrency was about 20 (12 workstreams + helpers + vl + coordinators).
- Running now, by evidence: claims show `vl2` and `coord3` newly active; recent commits `bb01b232` (lead brief) and `a6306a4c` (verification skeleton). No `-x` helper label holds a claim yet and no triage sub-lead has committed. 46 claude-related processes are visible, so launches are in progress; the exact count of running agents cannot be read from claims.
- Models: Fable (paused) 16+, Opus 5.5 about 9 (lead, 6 sub-leads, vl, handoff), Sonnet 1 (coord3), Haiku 0.
- Active tasks: implementation, none committed yet by sub-leads; verification, `PRE-FABLE-VERIFICATION.md` skeleton only (`a6306a4c`). Completed: 46 campaign commits since `468f69e1`; registry classified. Queued: all 107 needs-investigation and 27 requires-Fable items. Blocked: C-14, C-13 (see below).
- File ownership: every Fable claim (about 377 paths, 16 Fable labels) still stands; the sub-lead for a pair of workstreams works under that pair's labels.
- Test status: no suite result recorded by the verification lead yet. A baseline lives in VERIFICATION-REPORT.md (untracked, vl).
- Resource contention (13:06): load averages 18.4 / 10.4 / 19.2 (12 cores), swap 4787 of 6144 MB used (78%, 1357 MB free), 18 ruby/pytest/vitest/cargo processes, test-slot directory holds 1 entry. Not yet above the load-20 threshold, but swap is close to full: new heavy suites should wait for a slot. Re-check next pass; if load stays above 20 or swap grows, it goes to the top of CONFLICT-REGISTER.md.
- Remaining Fable assignments: 27 requires-Fable registry items (WS01, 02, 03, 05, 06, 08 design workstreams). Under the owner routing amendment (bb01b232) the sub-leads may reclassify these to Opus with written reasons.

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

fixed-earlier 42, fixed-here 10, superseded (checked clean, refuted, info) 74, needs-investigation 107, requires-Fable 27, requires-owner 3, blocked-by-other-campaign 7, confirmed-for-immediate-repair 0. 270 findings plus the index entry. The classification is mechanical (commit subjects, registry status, workstream design split); nothing was re-verified against code, so needs-investigation and requires-Fable are defaults, not findings. The triage agents should promote items to confirmed-for-immediate-repair when they verify them.

## Open blockers

1. C-14: `finance_controller.rb` held by paused ws04; WS03/WS05 need it. Needs the WS01+04 triage agent to commit or release.
2. C-13: `db/schema.rb` unclaimed; the WS02 and WS07 migrations must be committed with their schema.rb update by their triage agents (WS02+07 agent), WS02 first (`020000`).
3. Hotspot claims by paused Fable labels (see above) remain until the matching triage agent commits or releases them.
4. Reconciliation with the Production Mac is owner-only (see CONFLICT-REGISTER.md).
