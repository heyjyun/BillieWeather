# Research execution checkpoint

The owner requested research and integrated review before implementing the newly proposed systems. Existing engineering commits remain on main: 92e0368c, a717fd4e, 0dd39b78. The latest adds ordinary Web response ratings and preserves revocation attribution. Release gates remain in force. No new speculative production work in this research wave.

## Current-task execution rules

- Lead owns architecture, critical review and final engineering decisions. Available research agents handle bounded evidence collection; the dedicated usage monitor handles no other work.
- Use the decision register as the single queue for owner-controlled questions. Mark only the affected workstream WAITING_FOR_OWNER. File conflicts use BLOCKED_DEPENDENCY and retain their current owner.
- At verified 85% of either subscription window, checkpoint work and stop spawning. At 90%, checkpoint and pause the task and its children until explicit owner resumption. The monitor must report its actual data source and enforcement limitations. Do not authorize consumption of the owner's existing credits.
- Keep these controls task-local. No global settings, services or other sessions may be changed.

## Research intake queue (historical)

Collect evidence for product strategy, membership, UX, active learning, instruction governance, evaluation, ledger correctness, economics, privacy, fraud, infrastructure and BAIE integration. Then exchange proposals, reconcile contracts, record independent challenge and compile deliverables 00–13. Current technical evidence and tests are recorded in docs/progress/BAIE_2_FULL_IMPLEMENTATION_PROGRAM.md and docs/progress/BILLIE_CREDITS_SYSTEM.md. The completed review is recorded in report 11.

## Live assignments and backlog

| Slot | Assignment and file ownership | Acceptance |
|---|---|---|
| Lead/orchestrator | Master backlog, consolidated reports 00–13, cross-review, existing release verification | Reconcile all twelve research lanes and all forty engineering phases; distinguish tests, proposed behavior and owner decisions. |
| Infrastructure researcher (provider) | Read-only worker, schema, storage and wallet evidence. Lead writes workstreams/07-wallet.md and 11-infrastructure.md from its findings. | Locate actual code and constraints, compare alternatives, supply concurrency and recovery scenarios, then review the integrated draft. |
| Usage monitor (inventory) | Current root thread telemetry only, no repository edits | Surface 85/90% thresholds, credit movement, missing windows and cessation of monitoring. |

Capacity is three including the lead. No fourth simultaneous slot is available. At intake the Codex account endpoint and this thread's telemetry both returned only a weekly window, at 19%; five-hour enforcement is unverified. Do not confuse Codex account credits with Billie Credits. No changes to global client settings or other sessions.

Dependencies: existing phases 01–20 → BAIE regression verification; phases 21–29 → research on feedback, privacy, membership and learning; phases 30–40 → economic scenarios, accounting and administrative contracts. Consent and grant policies feed both contributor UX and the outbox. Evaluation provenance precedes instruction promotion. Design review precedes implementation of newly proposed systems. Schema coordination precedes relational persistence; verified local commits precede Development acceptance. Only production publication, commercial activation, live paid evaluation, final rewards and retention values need owner action. See the decision register.

## Consolidated task backlog and dependency graph

| ID | Workstream | Responsible | Dependency | Acceptance and state |
|---|---|---|---|---|
| B01 | Original account declaration and routing incident | Lead | Existing main | Delivered in build 935, including exact currency and manual correction tests. |
| B02 | BAIE runtime, task contract, entities and context (01–06) | Lead | Corpus and caller trace | Partially implemented. Test ambiguity versus confirmed defaults across server and device; achieve measured intent and first-turn targets. |
| B03 | Memory, retrieval, knowledge and learning (07–11) | Lead with worker evidence from researcher | B02, schema owner for persisted history | Test consent, expiry, provenance, restore and worker replay. Partial. |
| B04 | Interaction, tools, cross-module analysis and business feedback (12–15) | Lead | B02–03 and other engineers' module claims | Verify authoritative numerical trace and module feedback pairing; private Web response ratings delivered. |
| B05 | Evaluation, reliability, security, client consistency and release (16–20) | Lead, separate review | B02–04 | At least 800 representative entity cases, sealed evaluation, measured economics, client and release gates outstanding. |
| B06 | Feedback UX and governance research (21–22, 26–29) | Lead | Existing feedback and membership | Drafted ordinary/founder alternatives, consent lifecycle, withdrawal and fraud cases. Architecture review reconciled. Owner acceptance of new implementation is pending under D01. |
| B07 | Instruction optimization and evaluation research (23–24) | Lead and researcher cross-check | Curated lineage and version registry | Drafted component diagnosis, disjoint evaluation and rollback. Later implementation requires D01. |
| B08 | Wallet, membership, economics and metering research (25, 30–39) | Researcher supplies infrastructure/ledger evidence, lead integrates | Independent of B06 until shared events agreed | Compared storage and accounting alternatives, ran scenarios; concurrency and economics gates documented. |
| B09 | Independent challenge and integrated handoff (40) | Researcher challenges; lead adjudicates | B06–08 | Research review delivered. Nine findings reconciled in report 11. Awaiting D01. |
| B10 | Integration of existing engineering | Lead | Local main commits | Integration continues on local main. Track exact revisions, latest verified suites and release gates in the master register. No remote publication. |
| B11 | Task-only usage checkpointing | Dedicated monitor | Exact root thread telemetry | Alert at 85%, checkpoint and pause at 90%; unknown windows and credit caps are explicit limitations. |

Graph: B01 → B02 → B03/B04 → B05. B06, B07 and B08 use repository evidence concurrently → B09 → D01 → approved implementation. B10 and B11 run throughout. File-level coordination blocks only the corresponding edit. Commercial approval is outside the critical path for research.

Architecture review received and reconciled. Nine findings were reviewed; the principal changes concerned default attachment routes, invoice terminology, multi-grant atomicity, actual instruction gate coverage and corpus lineage. See 11_INDEPENDENT_ARCHITECTURE_REVIEW.md. The source inventory and review were performed by a separate read-only agent. The lead authored the reports; twelve research topics do not imply twelve simultaneous agents. The simulator passed all three example scenarios and three invalid-input checks.

The [master task register](../../progress/BAIE_MASTER_TASK_LIST.md) tracks every original deliverable and numbered phase. Latest assignments include a dedicated usage monitor, a separate entity-evaluation and tool-audit worker, and lead integration. Live Development status is available via `ops/dev-update.sh status`; installed desktop and running Web revisions can differ while the desktop app is open.

The economics workstream now includes a matched-cohort comparison of uncapped issuance, a cap, and a cap with expiry. Its six built-in scenarios retain unknown-cost handling, keep grant units separate from provider cost, and show the effect of later invalid validations on cost per useful contribution. Report 07 gives assumptions and the conservation figures. No runtime credit setting changed.
