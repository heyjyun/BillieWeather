# Agent organization (2026-12-10, about 14:20 CST)

Written by `claude-b2962c5e-rep1` (Sonnet 5.5) from the lead's inventory, claims (`ops/main-commit.sh claims`), WS "Model allocation" sections and `PRE-FABLE-STATUS.md`. Token figures are the runtime's `subagent_tokens` at the last notification (cumulative context processed, not billed usage). Blank means unknown. Every agent works in the single checkout on `main`: no worktree, no branch. Model ids are those the agents reported.

## Phase 1: Fable-led (12:05-12:55)

All Fable agents ended on the usage limit (HTTP 429) at about 12:55, with uncommitted work left in the tree and claimed; a copy of the WIP is in `~/.billieweather-dev/campaigns/claude-b2962c5e/wip-20261210T1302/`.

| Agent | Role | Label | Model | Status | Tokens / time | Deliverable | Codex-transferable |
| --- | --- | --- | --- | --- | --- | --- | --- |
| a9c6ccd5 | WS01 Google sign-in | ws01 | Fable 5.2 | terminated (429) | n/a | WS01 design, F1 WIP (later committed by Opus) | No for design (done); the remaining work is now Opus |
| a5b376fa | WS02 journal | ws02 | Fable | terminated | n/a | journal consistency design, WIP | Partly: implementation yes, invariants no |
| a33af65b | WS03 sync | ws03 | Fable | terminated | n/a | sync design, client commits | Partly |
| af589f6e | WS04 registration | ws04 | Fable | terminated | n/a | registration design, identity-api WIP | Partly |
| a1be6b4f | WS05 transfer | ws05 | Fable | terminated | n/a | transfer model record | Partly |
| a4a3e76c | WS06 budgets | ws06 | Fable | terminated | 312k / 35 min | budget engine, `6eef3936` | Yes for engine tests and Rails half |
| a26727e9 | WS07 lifecycle | ws07 | Fable | terminated | n/a | lifecycle WIP (51 claims) | Partly |
| a811bccc | WS08 standby | ws08 | Fable | terminated, no record file | n/a | none (record reconstructed by Opus) | Partly |
| ae665318 | WS09 AI/credits | ws09 | Fable | terminated | n/a | gateway changes, credits WIP | Partly |
| ab224b4d | WS10 data lifecycle | ws10 | Fable | terminated | n/a | manifest `dd903ea9`, `7fac0627` | Yes for tests |
| a9b22d67 | WS11 performance | ws11 | Fable | terminated | n/a | forecast service, benchmarks | Yes: measurement work |
| ad57eaff | WS12 release eng | ws12 | Fable | terminated | n/a | CI and release commits | Yes: mostly mechanical hardening |
| a575af09 | Coordinator | coord | Fable | completed | 250k / 27 min | dashboards, registries | Yes: bookkeeping |
| af2bf2a1 | Verification lead | vl | Fable | terminated, partly done | 217k / 27 min | VERIFICATION-REPORT.md | No: adversarial reasoning |
| a2089ead, abd32bf4 | WS07a/b helpers | ws07 sub | Fable | terminated | | receivables, forecast/receipt | Partly |
| a18f34a1 | WS08-A coordinator review | ws08 sub | Fable | terminated | | review | No |
| a53062ac | WS03 fork A (tag length) | ws03 sub | Fable fork | terminated | | `65318669` | Yes |
| a8ba9327 | WS04-C deletion reauth | ws04 sub | Fable | terminated | | `b40cd4a7` lineage | Partly |
| ac6372b0 | WS10 Rails lifecycle | ws10 sub | Fable | terminated | | Rails manifest | Yes |
| a9c11eae | ws09-a command retry | ws09-a | Sonnet 5.5 | completed | 56k / 11 min | `07b83a2c` | Yes |
| a9d57a0a | ws03-b sync notices UI | ws03-b | Sonnet | completed | 83k / 6 min | UI commits | Yes |
| aa0af1d1 | ws03-a device PWA-199/030 | ws03-a | Opus 5.5 | completed | 182k / 16 min | `decf7c89`, `47ac267f` | Partly |
| af5f7bce | ws11-a receipt blob serving | ws11-a | Opus | completed | 129k / 9 min | `5a135c29` | Yes |
| a1741066 | Coordinator 2 | coord2 | Sonnet | completed (2 passes) | 85k / 12 min | status passes | Yes |

Peak (phase 1): 14 top-level agents plus at least 10 helpers visible, so at least about 22 at about 12:40. Exact peak was not measured (inventory).

## Phase 2: pre-Fable (13:03 onward; lead on Opus 5.5)

| Agent | Role | Label | Model | Status (14:20) | Tokens / time | Deliverable | Codex-transferable |
| --- | --- | --- | --- | --- | --- | --- | --- |
| lead | Principal / orchestrator | `claude-b2962c5e` | Opus 5.5 (Fable 5.2 until 13:00) | active | | records, decisions, 7 claims | No: needs the whole context |
| ad2f97cb | Sub-lead WS01+WS04 | ws01, ws04 | Opus | running (reasoning/tests) | | `75fd0e8d`, `37ab112d`, `66285ae4`, `b40cd4a7` | Partly |
| a74d4145 | Sub-lead WS02+WS07 | ws02, ws07 | Opus | running, background work | 262k / 72 min | `decf7c89`, `11c47e31`, `824f9c7d` | Partly |
| aed708f8 | Sub-lead WS03+WS05 | ws03, ws05 | Opus | running | | sync and transfer follow-ups | Partly |
| a995996a | Sub-lead WS06+WS10 | ws06, ws10 | Opus | running | | `75e74783`, budget/data lifecycle | Partly |
| a3f6c0a7 | Sub-lead WS09+WS11 | ws09, ws11 | Opus | running | | credits commits `48032c45`, `336c0e21`, `4f7195b9`, forecast | Partly |
| a2015b32 | Sub-lead WS08+WS12 | ws08, ws12 | Opus | running | | `cb16a715`, `10176728`, CI | Partly |
| a7a83763 | Verification lead 2 | vl2 (helpers vl2-a/b/c) | Opus | running | | PRE-FABLE-VERIFICATION.md | No: adversarial |
| ad4c2df0 | Fable handoff prep | handoff | Opus | completed pass 1.5, pass 2 pending | 258k / 59 min | FABLE-HANDOFF.md, FABLE-TASK-REGISTRY.json | No: judgement on what needs Fable |
| aa995931 | Out-of-scope medium findings | oos (oos-c, plus 2 Sonnet helpers) | Opus + Sonnet | running (follow-up) | 246k / 69 min | `71a20a51`, `eb961d41`, `935a28af`, `7aa3b8f2`, `337583ab`, `24bb221f` | Yes for most items |
| a63be9b0 | Low-severity backlog | low | Sonnet | completed | 121k | `03f9ba9e`, `5e72e57b`, `22488a4f`, tax tests | Yes |
| a68dc66d | Coordinator 3 | coord3 | Sonnet | completed (2 passes) | 84k | PRE-FABLE-STATUS.md, registries | Yes |
| rep1 | Report writer | `-rep1` | Sonnet 5.5 | this run | | these three documents | Yes |

Helpers visible only through claim labels or records: `ws03-a` (2 claims), `ws03-b` (4), `ws06-x` (4), `ws12-a` (8), `oos-c` (10), `vl2-a/b/c` (commit subjects; no claims). Each sub-lead may run up to 3 helpers; the lead cannot see their count.

## Owned files (claims at 14:18, about 292)

`claude-b2962c5e` 7, `-low` 20, `-oos` 9, `-oos-c` 10, `-vl` 2, `-vl2` 2, `-ws02` 19, `-ws03` 19, `-ws03-a` 2, `-ws03-b` 4, `-ws04` 18, `-ws05` 13, `-ws06` 23, `-ws06-x` 4, `-ws07` 51, `-ws09` 20, `-ws10` 26, `-ws11` 10, `-ws12` 25, `-ws12-a` 8. WS01 and WS08 hold none now. Many of the older claims are dated 12:03 to 12:07 and belong to the paused Fable agents; the labels are reused by the Opus sub-leads taking over. Unclaimed files in the tree (224 changed paths) are listed in `CONFLICT-REGISTER.md`.

## Worktree and branch

None: `main` only, one checkout, no worktrees (project rule). No agent has its own copy; verification uses `git archive` exports in scratch directories.

## Verification status

Independent verification is done by `vl` (Fable, partial) and `vl2` (Opus): 56 CONFIRMED, 10 INCOMPLETE, 2 REGRESSED rows in `PRE-FABLE-VERIFICATION.md` (grep count, approximate), plus 4 Confirmed and 2 Incomplete in `VERIFICATION-REPORT.md`. Commits by the sub-leads after the last verification pass are unverified.

## Concurrency

- Current (14:18): 8 top-level agents running by the lead's list (6 sub-leads, VL2, OOS), plus an unknown number of helpers. Machine evidence: load average 46.4 / 41.1 / 46.3 on 12 cores, 30 ruby/uv/cargo/vitest-related processes (some belong to other projects on the machine such as Hippory). At 13:57 the coordinator counted 50 test processes and 3 `.test-slots` entries.
- Peak: at least about 22 simultaneous agents at about 12:40 (14 top-level plus 10 visible helpers); not measured exactly.

## Reporting relationships

```mermaid
flowchart TD
  Owner[Owner] --> Lead["Lead claude-b2962c5e (Opus 5.5 since 13:00)"]
  Lead --> SL1[Sub-lead WS01+WS04]
  Lead --> SL2[Sub-lead WS02+WS07]
  Lead --> SL3[Sub-lead WS03+WS05]
  Lead --> SL4[Sub-lead WS06+WS10]
  Lead --> SL5[Sub-lead WS09+WS11]
  Lead --> SL6[Sub-lead WS08+WS12]
  Lead --> VL2[Verification lead 2]
  Lead --> OOS[OOS agent]
  Lead --> LOW[LOW agent, done]
  Lead --> HO[Handoff prep, pass 2 pending]
  Lead --> C3[Coordinator 3, done]
  Lead --> REP[Report writer rep1]
  SL1 & SL2 & SL3 & SL4 & SL5 & SL6 --> H[Helpers: ws03-a, ws03-b, ws06-x, ws12-a ...]
  VL2 --> VH[vl2-a, vl2-b, vl2-c]
  OOS --> OH[oos-a, oos-b, oos-c]
  HO -.-> FH[FABLE-HANDOFF.md for a future Fable session]
  subgraph T["Terminated Fable phase (429 at ~12:55)"]
    WS[12 Fable workstream agents + about 8 Fable helpers]
    FVL[Fable VL]
    FC[Fable coordinator, completed]
  end
  Lead -. WIP and claims taken over by .-> T
```
