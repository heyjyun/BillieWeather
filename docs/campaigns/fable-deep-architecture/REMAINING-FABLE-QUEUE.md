# Remaining design queue (formerly the Fable queue; Codex-owned since 2026-12-10)

本次移交由所有者明确交给 Codex。以下状态按本地交付范围记录。

| 设计 | 本地交付 | 剩余依赖 |
| --- | --- | --- |
| D01 外币持仓账面价值 | 812d403b；两项合成验收描述待实施行为 | 账面价值再估值实施 |
| D02 变更订阅与写入代次 | 408f1856；既有契约与未来验收分开 | 服务端持久订阅、保留期 |
| D03 估值 | ecd8829b；4 日及 400 日报价验收 | D18 报价时效及 X03 跨机文件 |
| D04 故障切换时限与代次 | 61a43b7f；临时双库演练与时间预算 | 迁移负责人补丁与告警目标 |
| D05 模型财务数字的出处 | 已核对本地引用 | 另一台 Mac 的 FIE V2 接口和版本 |
| D06 预算结转 | 100f017d；自动预算结转与手工信封分开定义 | D5 关账政策 |
| D07 安全通知作业 | 当前运行方式见 WS04 | D16(e) 持久队列选择 |

Previous text (written for a partial handoff) follows; read "Concurrency with Codex" as "concurrency between Codex agents".

---

Author: `claude-b2962c5e-rep3` (Sonnet 5.5, `claude-sonnet-5-5`), 2026-12-10 about 14:30 CST, HEAD `10176728`.
Source: `FABLE-HANDOFF.md` (pass 1.5, F1-F9) and `FABLE-TASK-REGISTRY.json`, compared with `git log`,
`PRE-FABLE-VERIFICATION.md` verdicts and the WS files. Companion: `CODEX-HANDOFF.md` (T21-T24 there are items 1-4 here).

Rule used: an item leaves the queue only if its fix is committed **and** an independent verification verdict says
CONFIRMED. Otherwise it stays or is marked "implemented, awaiting verification".

## 1. What left the queue, and what did not

| Handoff item | Status | Evidence | Queue effect |
| --- | --- | --- | --- |
| F1 Google OAuth (WS01) | Done and independently verified | `75fd0e8d`, `37ab112d`, `be2877cf`; `849771d4` (25 adversarial cases, CONFIRMED). The issuer-case residual (VL2-9) is addressed by `37ab112d` but not yet re-verified | **Removed.** VL2-9 is a verification task (Codex T01), not Fable |
| F4 registration (WS04), F3 identity half | Implemented; verified | `66285ae4` CONFIRMED in `PRE-FABLE-VERIFICATION.md` §4.4; `e6dd964e`, `42806550` CONFIRMED | **Removed.** VL2-8 (deadlock) outstanding, Opus/Codex defect, not Fable |
| F4 O8 reauthentication | Implemented, awaiting verification | `b40cd4a7`, `e681a454` (migration confirmed); reviewed by an Opus helper, no VL2 verdict | Not a Fable item; listed for Codex T01 |
| F4 PWA-017 durable job backend | Open, optional | WS04.md "PWA-017 deferred" | Stays as item 7 (owner decision first) |
| F5 transfer (WS05) | No Fable part | handoff says none; implementation WIP | Not in queue |
| F6 budget (WS06) | No required Fable part | optional PWA-048/049 rollover model | Item 6 (optional) |
| F2 outbox (WS02) | Implementation WIP (Opus) | not committed | Not Fable; carrying-value revaluation stays as item 1 |
| F8 default-deny write fence | Implemented, awaiting verification | `cb16a715` (71 runs / 352 assertions, reviewed by Opus helper `ws08-a`; no VL2 verdict); patches 01-22 prepared, not applied | Prerequisite for items 4 and 3, not itself Fable |
| F9 credits, command integrity | Implemented, awaiting verification | `48032c45`, `336c0e21`, `4f7195b9`, `c0ebef3c`, `f1e44cc2`, `07b83a2c` (client half CONFIRMED) | Not Fable |
| OOS items PWA-002/098/100/105/143/144/157 | Implemented, awaiting verification | `eb961d41`, `24bb221f`, `71a20a51`, `935a28af`, `7aa3b8f2`, `337583ab` | Not Fable (were never in the queue) |

No Fable-reserved design item has been resolved by a commit. The five remaining design questions and two optional/gated items
below are all still open.

## 2. Remaining items

Common deliverable form: a written decision plus invariants in the named architecture file, failing tests that encode the rule,
and an implementation brief for Opus or Codex. Fable should not implement beyond what the brief's scope allows. Concurrency
with Codex: Codex may keep working on disjoint files (see each item) but must not change the named design files.

### 1. Carrying-value revaluation (F2, J6 for non-functional-currency positions)

- **Why Fable.** Competing system-wide financial invariants (brief rule 10 / routing criteria): entry immutability and
  `:vN` reversal versioning versus date-order determinism (J6) versus cost of re-valuing a chain of later entries versus
  `multi-currency-ledger.md` §6 (no periodic revaluation). Several long-lived solutions are plausible: chain re-post from the
  earliest changed date under the book lock; periodic revaluation entries; documented and detected exception.
- **Could Codex or Opus do it?** Opus or Codex can implement whichever rule is chosen and can write the property test
  harness; neither should choose, because the choice changes accounting semantics for every multi-currency Business book.
- **Remaining uncertainty.** Cost on large books (WS11 measurement needed), interaction with the outbox drain order, and
  whether the rule must also hold for carrying values created by transfers and card repayments.
- **Invariants.** J1-J11 of `journal-consistency.md` §6; J6 either holds for non-functional positions or the exception is
  explicit and detected by `Consistency`.
- **Dependencies.** WS02's outbox landed and green (T09); `journal-consistency.md` §7; `multi-currency-ledger.md` §6.
  No dependency on Task 01 for the design; the signal gate needs it for audits.
- **Concurrency.** Can run beside Codex T09 (it changes only the design doc and adds failing property cases to
  `journal_consistency_property_test.rb`; Fable must claim that test file after T09's owner releases it).
- **Deliverables.** Decision, alternatives, invariant text in `journal-consistency.md`; failing property cases;
  implementation brief in `workstreams/WS02.md`.

### 2. Server change feed with writer epoch (F3: PWA-077, PWA-200, FT-6)

- **Why Fable.** Complex distributed-state consistency: a per-user sequence written in the same transaction as every
  finance write (bulk and raw SQL), a cursor that carries the failover epoch, tombstones with retention and "cursor too old",
  and monotonicity across logical replication Mac to Neon and failback. `db/schema.rb` cannot carry triggers, so the
  tracking point must share F2's mechanism or justify another.
- **Could Codex or Opus do it?** Not the design. Opus or Codex can implement the endpoint, migration and device cursor
  once the contract is written, and Codex can write the PWA-200 clock-skew reproduction now (the fingerprint test in the
  handoff) as a failing test.
- **Remaining uncertainty.** Whether Task 01's `finance_change_log` (default off, D8) is reused; what a cursor may assume
  across failback (item 4); retention window.
- **Invariants.** Every committed finance write advances the sequence; a cursor from another epoch forces a full download;
  a download never deletes device work or budgets (`sync-contract.md` §2).
- **Dependencies.** Item 4's epoch semantics (run together or after, per `FABLE-HANDOFF.md` launch order); F2 tracking point
  (T09); WS03's merge rules committed (T19, Opus); WS05 `statements.sha256` rule; WS10 manifests.
- **Concurrency.** Beside Codex on other files; not beside edits to `sync-contract.md` §9 or `store.ts` hot files.
- **Deliverables.** `sync-contract.md` §9 contract; additive migration proposal (prefix `20261210030000`) claimed only when
  added; failing tests for clock skew and epoch change; owner decision D8 recorded.

### 3. Valuation contract (F7: PWA-001, PWA-036, PWA-040; FT-2)

- **Why Fable.** Competing system-wide financial invariants plus a cross-campaign file constraint: ledger valuation
  (Task 01's `fx/ledger_values.rb`, other Mac, not editable here), net worth (`Fx::Portfolio`), reports and the device each
  have different missing-rate and staleness semantics across about seven conversion paths (`conversion_paths_test.rb`
  from `eb961d41` pins today's behaviour, which helps).
- **Could Codex or Opus do it?** Implementation of non-Task-01 parts, yes, after a contract. The contract itself no:
  it must settle base-currency source of truth, staleness bounds and rounding by currency decimals for every consumer.
- **Remaining uncertainty.** What Task 01 changed on the Production Mac; whether its materialization already encodes a
  rule; PWA-144's device formatting (`7aa3b8f2`) is display only and does not settle valuation.
- **Invariants.** One base-currency source; a rate older than the bound is unknown, not zero; rounding by the reporting
  currency's minor unit; same result in ledger, net worth, reports, device.
- **Dependencies.** CONFLICT-REGISTER Part B (Task 01 reconciliation), WS07 lifecycle landed (T12), `multi-currency-ledger.md`,
  `global-currency-fx.md`, `FT-2-valuation-contract.md`. Design-only start is possible now.
- **Concurrency.** Beside Codex T12 (different files: only `docs/architecture/valuation-contract.md` new, plus failing
  tests that do not need Task 01 files).
- **Deliverables.** `valuation-contract.md`; call-site table (what changes where); failing tests; summary in `WS07.md`.

### 4. Failover availability and epoch decisions (F8: PWA-170, PWA-015, L8, epoch semantics, PWA-168 options)

- **Why Fable.** Cross-subsystem trade-offs with several long-lived solutions and distributed-state consistency:
  (a) PWA-170 lease length/hysteresis: a 90 s lease and about 65 s of failed heartbeats close the fence and terminate all client
  backends: availability versus split-brain, coordinator as single point of failure; (b) PWA-015 bound on fenced transactions
  holding the Neon fence row `FOR SHARE` across network I/O and job batches; (c) L8: whether the local epoch gate must be
  called; (d) epoch guarantees for item 2; (e) PWA-168 alerting channel options (the channel is an owner choice).
- **Could Codex or Opus do it?** Codex or Opus can run simulations (T06), enumerate write paths (T07) and prepare
  patches; deciding thresholds and gates is not their job. WS08 reserved these with written reasons.
- **Remaining uncertainty.** Real network behaviour of the coordinator (not measurable here); no live failover test is
  authorized; simulation results for the final patch series are not yet run (T06).
- **Invariants.** I1-I6 of `FAILOVER_WRITE_INVARIANTS.md`; a standby process denies writes unless the context holds an epoch
  (`cb16a715`, awaiting independent verification).
- **Dependencies.** `cb16a715` verified (T01); T06 results; migration lead `claude-582ff47d` (C11 window until about
  2026-12-11 01:00 UTC) for anything in `ops/local-production`, `ops/cloudflare`, `fence.py`: patches only
  under `patches/ws08/`.
- **Concurrency.** Beside Codex T06/T07 (different files: design doc, simulation scenarios, patch drafts). Fable must not
  edit files claimed by CX-2.
- **Deliverables.** Extended invariants doc; simulation scenarios in `patches/ws08/sim/`; Rails tests for repository changes;
  patch files for ops changes; owner-choice summary for alerting. Nothing applied to Neon, Cloudflare or the Production Mac.

### 5. Grounding of model-produced financial figures (F9: PWA-088, PWA-089), gated

- **Why Fable.** Cross-subsystem trade-off with several long-lived solutions, and a conflict with the dormant FIE V2 branch
  `fie-v2-baie` (other Mac), which rewrites `evidence.rb`, `numeric_guard.rb`, `verification.rb`.
- **Could Codex or Opus do it?** After the owner decides FIE V2's fate and a contract exists, yes (implementation).
  Before the decision: nobody should design a second mechanism.
- **Remaining uncertainty.** Whether FIE V2's approach is merged or this repository designs its own.
- **Invariants.** Every financial figure in model output (agent, AI Insights, Ask Billie, report commentary) is verified
  against tool or ledger evidence before it reaches a person; no second grounding mechanism.
- **Dependencies.** Owner decision on FIE V2 (OWNER-DECISIONS, D13 area); WS09's credits/gateway work committed.
- **Concurrency.** Not before the decision. Then beside Codex T13 only on non-`app/services/ai` files; `ai-runtime.md`
  and `test/services/ai/` are shared, coordinate through `WS09.md`.
- **Deliverables.** Contract in `ai-runtime.md`, failing tests under `test/services/ai/`, implementation brief for Opus.

### 6. One rollover model (F6: PWA-048, PWA-049; FT-8), optional

- **Why Fable.** Optional: the budget engine's rollover semantics touch every historical period; only worth a Fable window
  if WS06's triage records an escalation. Per `FABLE-HANDOFF.md` F6 has no required Fable part.
- **Could Codex or Opus do it?** Yes: Opus can decide within `budget-engine.md` §9-§10 unless the restatement default (owner decision O4)
  changes it.
- **Uncertainty.** O4 (grace period versus restatement rows default). **Dependencies.** WS06 Rails side landed (T11).
- **Deliverables.** If kept: decision in `budget-engine.md`. **Recommendation:** remove from the Fable queue unless WS06 reports otherwise.

### 7. Durable job backend for `AccountSecurityDeliveryJob` (F4: PWA-017), gated

- **Why Fable.** Several plausible long-lived solutions (Sidekiq/Redis versus database queue) gated by the standby job
  guard; new infrastructure is an owner decision.
- **Could Codex or Opus do it?** Yes, after the owner chooses the backend. Fold the design into item 4 if both are scheduled.
- **Uncertainty.** Cost and operations budget; behaviour under the job guard and failover. **Dependencies.** Item 4; owner approval.
- **Concurrency.** Not before the decision. **Deliverables.** Job-backend decision, guard integration spec, implementation brief.

## 2b. Launch order and sizing (historical, for a Fable window; Codex order is in `CODEX-HANDOFF.md` section 3)

1. Prerequisites that are not Fable: T01 verdicts (`cb16a715`, lifecycle, credits), T06/T07 results, T09 landed.
2. Window 1 (design only, up to three agents): item 4 (with item 2 reading its epoch notes), item 2, item 1.
3. Window 2: item 3 (after Task 01 reconciliation is at least understood), item 5 if the owner has decided FIE V2.
4. Items 6 and 7 only if triggered. Each window needs only the WS file, one architecture document and the named tests, so
   context loads are small compared with the 12-agent launch that reached the usage limit at about 12:55.
5. Counts: required 5 (items 1-5; 5 is gated by an owner decision), optional 2 (items 6-7).

## 3. Returning an item to Fable (escalation rule)

Codex owns every item above. Return one to Fable (or Claude) only when at least one of these holds, and then write the reason
in this file under a heading "Returned to Fable: <id>" with date, what was tried, the open question, and the exact files and
tests another provider needs:

1. Two designs both hold up after Codex has written the invariants and failing tests, and the choice changes accounting
   semantics for every multi-currency book, or availability versus split-brain behaviour, in a way Codex cannot settle by tests
   or simulation.
2. The design needs context that only lives in a Fable agent's lost conversation and cannot be rebuilt from the WS file, the
   architecture document and the tests within one working session.
3. A high-impact independent review is wanted and the owner has re-enabled Claude reviewers.
4. The owner asks for it.

Set the registry state to BLOCKED with `owner_decision` "return to Fable" (not the owner's decision to take, only to start the
Fable session with `FABLE-MASTER-PROMPT.md`), keep all work on `main`, and continue with independent tasks. Do not return a task
merely because it is hard or the context is long.

D05 接口依赖已在本地逐项核对。本机可见 `app/services/ai/grounding.rb`，仓库引用只有 `main` 和 `origin/main`，没有另一台 Mac 的 FIE V2 实现。收到该实现的提交或接口清单后，才能比对金额、来源、币种、日期及四舍五入的归属，并决定哪些测试可沿用现有实现。D07 的队列选择和重启后的验收条件见 WS04。
