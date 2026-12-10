# Model usage assessment (2026-12-10, about 14:20 CST)

Written by `claude-b2962c5e-rep1` (Sonnet 5.5). No numbers here are invented; everything is from the lead's inventory, claims, `PRE-FABLE-STATUS.md`, `CONFLICT-REGISTER.md` and git history.

## 1. What was measured and what is missing

Measured: per-agent "tokens" (the runtime's `subagent_tokens` at the last notification: cumulative context processed) and wall-clock durations, for 14 agents only. Examples: WS06 Fable 312k at 35 min; coordinator (Fable) 250k at 27 min; VL (Fable) 217k at 27 min; sub-lead WS02+WS07 (Opus) 262k at 72 min; OOS (Opus) 246k at 69 min; handoff (Opus) 258k at 59 min; Sonnet helpers 56k to 121k; Opus helpers 129k and 182k.

Not measured (not available to the lead): billed usage per model, input versus output split, cache hits and cache writes, usage of the lead session itself, usage of helpers launched by sub-agents, and the usage of the 11 Fable agents without a token figure. The "tokens" figure is context processed, not cost, so totals across agents or models cannot be turned into a spend or a quota share.

The only hard fact about quota: the Fable limit was hit (429) at about 12:55, roughly 50 minutes after 12 workstream agents and about 8 helpers started at about 12:05.

## 2. Likely causes of fast consumption (qualitative, with evidence)

1. Very high Fable concurrency. 12 workstream agents plus about 8 Fable helpers ran for about 50 minutes (inventory). Each loaded a large starting context: `AGENTS.md`, the brief, the nightly review, audit-register excerpts and many source files. Starting context is paid once per agent, so 20+ agents multiply it.
2. Coordinators re-read the same records each pass. Fable, then Sonnet coord2 and coord3, could not wait between passes (waits over about 3 minutes go to the background), so each pass reloaded the registries and status files (inventory).
3. Machine overload forced re-runs. Load average 35-83 on 12 cores from 13:05 and still 46 at 14:18; swap 72-78%. Some test runs died; agents repeated work (inventory, `CONFLICT-REGISTER.md`).
4. Sub-leads with long accumulated contexts. Opus sub-leads run 70+ minutes (262k tokens at 72 min); every later turn carries that history. They also each manage up to 3 helpers.
5. Large record files kept up to date by many agents (WS files, registries) are read repeatedly by VL, coordinators and the handoff agent; the 271-entry task registry alone is a big file.

These are inferences from the evidence; none can be confirmed without billed usage.

## 3. Parallel efficiency

Unused opportunities:
- The work was split by workstream, but several workstreams touch the same files, so most parallelism was spent on waiting or on conflict resolution (about 292 claims, with 51 held under `ws07` and 26 under `ws10`).
- Mechanical work (CI hardening, tests, file counts, registry classification) ran on Fable or Opus agents instead of Haiku or Sonnet in phase 1.

Bottlenecks (from `PRE-FABLE-STATUS.md` and `CONFLICT-REGISTER.md`):
- Long-held hotspot claims by paused agents: `clients/universal/src/services/store.ts` (ws03-a, since 12:38), `clients/universal/src-tauri/migrations` (ws03-a since 12:31), `app/controllers/client_api/v1/finance_controller.rb` (ws04 since 12:10, blocking WS03 and WS05), `app/controllers/finance/base_controller.rb` (ws11-a), `services/identity-api/identity_api/main.py` (ws01). These were held for 25 to 60+ minutes by agents that had stopped.
- `db/schema.rb` and SQLite migration numbering are serial by rule; two untracked Rails migrations waited for it.
- Test-slot contention: three `.test-slots` entries and 50 test processes at 13:57 on a 12-core machine with load around 40-60; the machine also runs other projects.
- Commits are serialized through `ops/main-commit.sh` with one lock.

Duplicate work and repeated investigation:
- Three coordinator agents in turn re-derived the same status; several verification passes (VL, VL2-a/b/c) re-ran clean exports of overlapping commits.
- WS08's record had to be reconstructed after the Fable agent stopped without writing one (`10176728`); WS investigations that were uncommitted were partly redone by Opus sub-leads.
- Initialization overhead: every new agent re-reads the brief and workstream record.

## 4. Opus work that could move to Sonnet, Haiku or Codex

Candidates (judgement, not measured):
- Coordination passes, dashboards and registry classification: already moved to Sonnet; keep there. Mechanical counts (claims, commits per workstream, file counts) can be Haiku.
- Out-of-scope and LOW fixes with a clear spec (PWA items with a written expected behaviour, locale strings, aria-labels, date parsing): Sonnet, with the existing Opus review of the diff.
- Test writing for already-designed behaviour (budget, credits, data-lifecycle manifest, lifecycle choke point): Sonnet or Codex, written against the WS file.
- Release and CI hardening in WS12 (workflow pinning, read-only tokens, export scripts, test reporter): Sonnet or Codex; it is largely mechanical.
- Applying ready patches in `patches/` (WS01, WS08, WS12 O6): Sonnet or Codex, reviewed by one Opus agent.
- Verification re-runs of exports and test suites: Haiku or Sonnet executes; Opus only writes the adversarial test and judges the verdict.
- Record keeping (WS files, owner decisions list): Sonnet.

Should stay on Opus (or Fable): cross-system financial invariants (journal consistency, valuation contract, sync change feed), security design (reauthentication, standby fence semantics), and adversarial verification.

Quality caution: moving work down is only free where there is an independent check (tests and a reviewing Opus agent); the verification tables already show INCOMPLETE and REGRESSED verdicts for several repairs, so unreviewed delegation is not risk-free.

## 5. Practical recommendations

- Cap simultaneous agents by machine capacity (load above 40 on 12 cores made tests unreliable) rather than by workstream count.
- Release claims when an agent stops; hotspot claims blocked other workstreams for an hour.
- Record billed usage per model at the session level so the next assessment is based on measurement.
