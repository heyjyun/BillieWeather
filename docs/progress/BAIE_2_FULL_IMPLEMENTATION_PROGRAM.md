# BAIE 2.0 implementation program

Baseline is Development build 935, main 37548e66. Integration is local main only. Use the existing file-claim coordinator before each edit. The earlier implementation matrix and measured baseline are in [BAIE adaptive runtime](BAIE_ADAPTIVE_RUNTIME.md). Production release is on hold.

## Dependencies and execution queue

An arrow indicates that the downstream result consumes the upstream contract.

- Audit → router and tier assignments → task planning → financial tools → cross-module answers.
- Entity resolution → permission-scoped context → retrieval and memory → structured responses → client restoration.
- Confirmed business outcomes → learning queue → candidate verification and versioned publication → local synchronization → downstream evaluation.
- Independent held-out data → regression measurement → safety and client verification → release decision.
- Schema-dependent work must coordinate with the owner of db/schema.rb. Evaluation, router, retrieval and client contract work can proceed independently.

| Phase | State at intake | Implementation evidence | Executable work and verification |
|---|---|---|---|
| 01 Architecture | Partial | Ai::Gateway, BillieCommand::Gateway, universal Accounts interpreter, Finance::AskBillieGlobal | Trace the four entry points, compare contracts, record parallel owners and measure duplicate behavior. |
| 02 API router | Partial | Ai::Router selects a single target. Gateway supports ordered targets and reserves each call. | Add bounded S2→S3 failover for eligible tasks. Test hard refusals, pinned routes and first output. Verify adapter capabilities and interface selection. |
| 03 Tiers | Partial | Ai::Tasks, LayerConfig, Managed, Categorizer, SystemOne, SystemTwo | Trace confidence thresholds and escalation, verify low-confidence ambiguous paths and cost constraints. |
| 04 Task planning | Partial | BillieCommand::Protocol, Execution::Validator, RiskPolicy, billie-actions/1 | Compare lifecycle fields, idempotency, authorization and multi-step behavior across entry points. |
| 05 Entities | Partial | Execution::EntityResolver, SystemOne::Extractor, finance-core, Universal accounts | Inventory each entity kind, resolve aliases and collisions, verify create/update intent and multilingual corrections. |
| 06 Context | Partial | ContextBuilder, PromptCompiler, AskBilliePageContext, ConversationWindow | Check permission filtering before truncation, relevance, summaries and invalidation. |
| 07 Memory | Partial; Web comparison history persisted | AssistantMessage, ResponsePreference, Knowledge, execution history | Design additive artifact persistence, restore consent-scoped history and exercise revoke, expiry and deletion. |
| 08 Retrieval | Partial | FinancialReads, Knowledge, ReviewedKnowledge | Verify freshness, ranking and source precedence; measure relevance on synthetic account and knowledge cases. |
| 09 Knowledge | Partial | MerchantRule, ReviewedKnowledge, Knowledge | Verify conflict precedence, effective dates, provenance and invalidation for every supported source. |
| 10 Learning | Partial | LearningOrchestrator, command learning registry | Trace confirmed outcomes through promotion, measure downstream improvement, demonstrate rollback. |
| 11 Worker | Partial | CloudLearning, personal and global learning scopes | Verify claiming, lease expiry, dead-letter handling, weekly scheduling, offline sync and observability. |
| 12 Interaction | Partial | billie-response/1, AskBilliePanel, Web widget, legacy confirmation cards | Exercise streamed and historical structured responses, cancellation, corrections and safe recovery. |
| 13 Tools | Partial | Ai::FinancialReads, Ai::CommandTools, command Registry, ModuleCatalog | Map requested modules to schemas, permissions, side effects and real entry points; identify missing tools. |
| 14 Cross-module | Partial | FinancialReads, cash-flow and receivable analysis | Trace figures to authoritative sources, validate missing data, mixed currencies and estimates. |
| 15 Feedback | Partial; some module paths claimed | ForecastEvaluation, AssistantFeedback, command events, receivables migrations in progress | Map each predicted/realized pair to a confirmed event, verify deduplication and revocation. |
| 16 Evaluation | Partial | 268 command cases across three splits; just nine held-out account-slot cases | Build separate versioned entity corpus with at least 800 representative cases, preserve sealed split, measure ambiguity and resolution. |
| 17 Cost and reliability | Partial | UsageMeter, LayerMetrics, Billing, gateway circuits | Verify per-attempt and per-task totals, timing, cache effects and cutoff after output. Live evaluation requires separate authorization. |
| 18 Security | Partial | Command risk policy, policy checks, receipts and scoped execution records | Review code and test tenant boundaries, malicious data, stale previews, durable retries, erasure and learning isolation. Independent sign-off pending. |
| 19 Clients | Partial | Web and Universal clients share accounts/presentation code; build 935 installed | Verify authenticated transport, restored cards, revocation and Web/Dev/Stable visibility. |
| 20 Release | Blocked | 935 installed; S1 intent 97.30%, explicit plans 97.30%, account resolution 7/9 | Re-run isolated suites, record exact build and health, evaluate every gate; owner controls remote and Production. |

## Verification discipline

Tests use synthetic data and local fixtures. Record independent review only with identifiable reviewer evidence. Runtime discovery of code or configuration alone cannot verify deployed cloud schedules, live model quality or financial calculation correctness. Treat generated template variations separately from independently authored cases.

## Feedback, instruction optimization and Billie Credits

The owner expanded this program with phases 21–29. These extend phases 07–12 and 16–20. The normal entry points, worker and contributor UI must be exercised together before the lifecycle can pass. Independent review and Production authorization remain separate gates.

| Phase | State and evidence | Implementation queue and acceptance |
|---|---|---|
| 21 Feedback | Partial. Insight rating supports reasons, optional note and withdrawal. | Reuse existing controls across AI surfaces; add issue kinds, optional expected behavior, separate consents, filtered preview and attachment lifecycle. |
| 22 Processing | Partial. LearningScope receives a decision_feedback count without submission identity. | Persist submission, minimize and bind server-observed diagnostics, deduplicate, cluster, classify component and independently reproduce. |
| 23 Instructions | Partial. Command plan prefix has a version; agent and general answer use in-code text. | Centralize active bindings with release provenance and immutable versions; exercise rollback, capability restrictions and rejection. |
| 24 Optimization | Partial. Command rules already have offline and shadow gates. | Produce reviewed candidates and synthetic regressions from confirmed aggregate issues. Compare against disjoint data, cost, safety and latency before controlled release. |
| 25 Credits | Missing. Existing AI usage accounting serves another purpose. | Implement append-only idempotent contribution postings, lock balances, configurable caps and quality-based review; validate reversal and redemption concurrency. Commercial redemption remains off. |
| 26 Contributors | Partial. Users can edit and withdraw insight ratings. | Add submission status, reward history, privacy controls and resolution notifications in Settings and Ask Billie. |
| 27 Administration | Partial. Developer and evaluation surfaces already exist. | Add gated feedback distribution, review, candidate/evaluation history, rollback and reward adjustments; test denial on ordinary Web and Stable. |
| 28 Governance | Partial. Owner scoping and deletion exist for insight profile data. | Separate operational records from consented anonymous contribution data, propagate retention/withdrawal, test erasure and prevent promotion of private content. |
| 29 Operation | Partial. Existing maintenance job can process learning without a running client. | Exercise intake → processing → verified contribution → evaluation → controlled candidate → rollback/withdrawal on the real local worker entry point. |

Feedback schema and credit ledger migrations require the existing db/schema.rb claim. Insight card controllers and components are also under active ownership. Independent instruction-registry work, diagnostic minimization contracts and tests can proceed. Feedback text, optional materials and private financial details must never directly become instructions or authorize a reward.

## Platform credit program

Phases 30–40 and the Answer & Earn contribution flow are tracked in [Billie Credits System](BILLIE_CREDITS_SYSTEM.md). The contribution experience spans phases 21–29 and 37. Submitters see contextual questions and a potential quote; only validation can authorize issuance. Ordinary clarifications, financial management, feedback and internal learning have no credit charge.

Checkpoint from build 935: general conversation can recover from an unavailable S2 target on S3 before emitting output. Pinned targets and quota refusals do not use another tier. The execution resolver intersects institution and card suffix criteria. The first four production instruction bindings now load reviewed, digest-checked repository revisions. The combined AI, System One and command protocol test run passed 149 tests and 1,232 assertions. The tests use synthetic data and mocked providers.

Founding Member amendment applies to phases 21–40. Ordinary users retain issue reporting, corrections, optional material and privacy choices. Only active Founding Members can access rewards, invitation opportunities and the contribution dashboard. The active Community::Honor founding_member grant is independent of subscription, payments, patron honors and wallet balance. Check it at every rewarded stage using the server-side entitlement, including immediately before issuance. Revocation stops future earnings; it does not remove earned units.

The first founder-gated integration exercises ordinary authenticated diagnostic preview, optional contextual questions, founder-only reward quotes, spoofed membership, revoked grants, foreign requests, and exclusion of mandatory clarification. The focused ledger, contribution and existing membership suites passed 31 tests with 336 assertions. The pure wallet simulator reconciled its posted entries; it is not a deployed wallet writer.

Ordinary members can now rate or withdraw a rating on a saved Web Ask Billie answer, including after reopening the conversation. The server validates owner and role, persists only the selected enum, deduplicates unchanged ratings and deletes ratings when the conversation is cleared. This personal signal does not create a reward or collect diagnostics. The real headless Chrome test exercised a streamed synthetic answer, a rating, navigation, restoration and withdrawal. The browser and eligibility test command passed four tests with 32 assertions; the related API/service suite passed 60 with 559 assertions. Duplicate membership revocation also preserves the original revoker and reason.

Phase 16 entity evaluation checkpoint. The new corpus contains 37 candidate cases across three synthetic books and 22 variant families. Six cases require clarification, 11 expect a missing entity and 20 expect a unique match. The Rails evaluator passed all 16 account/category cases and the read-only PostgreSQL lookup passed all 21 fixed-asset/recurring-rule cases. The combined corpus, coverage and evaluator tests passed 10 tests and 76 assertions. The loader rejects lineage leakage across splits. This corpus has zero sealed cases. Independent verification, real-traffic representativeness and 763 further cases remain outstanding against the 800-case gate. The candidate counts measure record resolution after mention extraction. They do not measure end-to-end parsing.

The [persistent master task register](BAIE_MASTER_TASK_LIST.md) reconciles all 22 master deliverables, phases 01–40, research outputs and later amendments. The [Phase 13 tool audit](BAIE_TOOL_COVERAGE.md) maps 13 finance domains to registered handlers, owner scope and required tests. After adding transaction selection, phase 16 has 53 synthetic candidate cases in five books and 28 variant families; the combined corpus suites passed 13 tests and 91 assertions. The 800-case gate remains 747 cases short. Run the candidate-only inventory with `bin/rails baie:entity_inventory`. Full build and release gates remain open.

Phase 16/17 checkpoint. Stored and CLI regression results now apply the same floors, and the offline candidate-promotion check rejects foreign account references. The three focused evaluator/learning suites passed 19 tests and 114 assertions. The separate owner-authorized Development model harness requires an explicit estimated-cost ceiling, bypasses response caching, and supports local paired reporting. Live cost and quality checks remain gated by D03. See the runtime checkpoint for the verified scope.

Phase 19 now renders server-authorized comparison artifacts on the Web history path using the existing live response renderer. The two focused Web test files passed five tests, including legacy history, literal labels, financial-context filtering and clearing. Saved message rows still lack a structured artifact field. End-to-end persistence and restart restoration remain open.

Phases 13–16/19: ten new budget selection candidates take the entity corpus to 63 cases, 7 synthetic books, 48 incidents and 33 variant families. The cross-module budget preview computes an amount from eligible spending in the correct project and period, shows its basis, and asks for clarification when the result rounds to zero. Existing budget-relative behavior passed its gateway regression. The committed shared client source and regenerated Web bundle passed the freshness check. Representative coverage and independent sealing remain outstanding.

Phases 07–09: commits `c5fafe5f` and `27448332` verify scoped merchant precedence and retrieve operation memory from actual commit receipts. The registered tool, Gateway, undo and retention paths passed 10 tests and 57 assertions. See the runtime checkpoint for scope and limitations.

### Phases 04–05, 11 and 16 verification

The separate candidate account-mention harness (`baie:evaluate_account_mentions`) passed 8/8 using the production plan validator and owner-directory resolver. Four cases require explicit account resolution, two require clarification. Existing held-out command quality remains below the 98% intent and first-pass targets. Local Gateway tests exercise per-item selection, answering an indexed account question and preserving both legs of a transfer. The combined worker, command and evaluator run passed 78 tests and 481 assertions on an isolated local database; the runtime checkpoint records measured parser latency and the earlier failure.

Worker tests exercised a delayed response after lease replacement and fair admission after repeated failures. Hourly remote execution of this revision, quarantine/replay policy and release authorization remain open. Phase 19 native history after app restart is tracked as D06. Current native account-level consent covers question processing and financial reads, and the existing apps keep conversation in memory. Web history has a separate persistence dependency on the existing schema claim.

### Phases 07, 10, 12, 14 and 19

The Web history persistence dependency closed on local main with `5e698dee`. Authorized monthly tables restore after another request, while revocation removes comparison data and clearing deletes the stored rows. The latest Web widget suite passed six tests, including reopen after revocation. Native restart remains D06. Rule rollback, registry unavailability, isolated candidate evidence and authenticated Web replay passed 20 tests with 159 assertions. Missing booking-date FX evidence clears an existing comparison and valuation recovery restores it with exact values; the financial/Web suite passed 33 tests with 211 assertions.

### Account aliases, optional invitations and transport accounting

`f653392b` prevents a deleted or archived alias from becoming a different account or an aggregate balance. `da000c1c` evaluates tag ownership at the normal read-only preview boundary. The combined tag and alias suite passed 18 tests and 110 assertions. Candidate coverage now totals 71 record-resolution cases across 9 synthetic books and 53 incidents. In the distinct held-out command suite the reported intent and first-pass plan accuracies remain 97.30%.

`e61788e2` stops delivery when cancellation occurs within a coalesced SSE chunk. The mocked retry/cancellation and runtime run passed 43 tests and 307 assertions. `8ba22dc9` distinguishes intentional guard outcomes and cancelled mandatory questions from optional reward opportunities; the founder/ordinary feedback suite passed 9 tests and 50 assertions. The research economics scenarios are illustrative and decision-gated. See the master register for current latency variability, research gates and client scope.

### Forecast evidence, reviewed counts and bounded tool results

- Phase 13. `fc4fe348` exposes an optional imported-statement assignment count through the existing inbox. Owner isolation, schema validation, default output and skill selection passed five tests with 77 assertions. `360722ff` gives each of six reconciliation counts its unit and source scope. A real confirmed amount mismatch moves in and out of the most recent 100 matched receipts when its update order changes.
- Phases 14–15. `5ba7f509` carries partial opening balances, missing valuations and unpriced recurring items through the forecast command and shared card. An observed negative retains its date. All 16 forecast and card service tests passed using the normal local forecast engine. The shared React card passed a separate test. The linear-only run initially failed the pre-existing Prophet-specific expectation; the default-engine run passed that assertion. The isolated fixtures contain no customer data.
- Phases 03/17. `7a0161eb` keeps each tool response valid JSON. Oversized results cannot certify an answer. When final context fills, small verified results take precedence and the transcript retains an explicit record for each omitted result. Five registered-tool and mocked runtime tests passed 34 assertions, including the 101-receipt cutoff and the eight-call final round. No paid calls ran.

### Local acceptance through Development build 1072

| Workstream | Accepted locally | Remaining dependency |
|---|---|---|
| Worker (11) | `def2a4f5`, `c478fd8c`, `8eba0c23`. Scope-specific backoff, bounded automatic retries, a durable per-input hold, fresh-evidence recovery and attended local replay with immutable failed-run identity. Nineteen Rails tests passed 151 assertions. The CLI's accept/cancel paths and two Development manifest tests used no network. | Observe a scheduled remote execution with a disconnected device under the existing release controls. |
| Accounts and memory (05–08) | `060bd504`, `1b90b553`, `886537a0`, `25a26633`. Transfers preserve both account legs and explicit registered currency codes. Archived accounts cannot acquire a new confirmed shortcut. English alias boundaries and overlapping phrases now respect category intent. The registered merchant read rejects expired or unsupported private knowledge on the next lookup. All 166 selectable currency codes were exercised before and after a quantity. Nine currency/account tests passed 386 assertions. Five knowledge tests passed 86 assertions. | Continue independent multilingual cases, cross-device checks and sealed evaluation. |
| Financial reads (13–15) | `d891c9be`. The project-period tool agrees with the ledger report on income, refunds and expenses. Complete/partial coverage, all-unvalued data, private labels, group limits and a second owner were tested. | Other page workflows and cross-module business feedback remain partial. |
| Evaluation (16–17) | `3233eaac` adds eight invoice/customer identity cases using the feature-gated registered read for two owners. Total candidate inventory is 79 cases, 11 books, 61 incidents and 43 variant families. The distinct 145-case held-out command suite still reports 97.30% intent and 97.30% first-pass accuracy, 7/9 exact accounts, zero false mutations and zero foreign account references. The 401-test offline sweep passed 2,677 assertions. The 41-test focused suite passed 287 assertions. Recent 120-parse p95 samples were 14.7, 12.6 and 26.8 ms. | 721 more representative record-level cases, independently sealed labels, 98%/99% thresholds and repeatable latency on a representative workload. |
| Credits and privacy (18/21–40) | `7daad1d0` enforces exact JSON integer types on ledger replay. `158ccfe5` proves ordinary contributors retain only allowed preview metadata after raw-input expiry and lose that preview when metadata expires. Six integration tests passed 41 assertions. | D01–D05 govern newly proposed systems, commercial policies, paid evaluation and sensitive-data handling. D06 covers native history. |

At the build 1072 observation, Development Web and identity returned HTTP 200 on staged build 1069; the open desktop was build 938. The TypeScript mount-import correction `663a594f` cleared the prior committed-build failure. The shared working checkout separately had two TypeScript errors in uncommitted Budget files owned by another workstream. The 18 focused client checks passed. Stable remained build 179. Weekly usage last reported 78% at 12:43 UTC; the five-hour window was absent and the recorded credit balance was 65.25306. Local accounting and evaluation use synthetic fixtures and mocked transports. No Production acceptance is implied.

### Metering and numerical acceptance

- Phase 17. `138b9748` ties unique usage events to the owner and task across multiple provider rounds and worker attempts. `07d226fb` preserves actual/estimated provenance in the shared assistant panel and shows microdollar precision across six interface languages. `1c8f41b0` withholds incomplete totals in both daily and per-tier history. A measured zero remains visible, unreported or retried actual costs remain unknown, and complete estimates remain available. The task-accounting suite passed 47 tests and 322 assertions, the client passed ten tests, and layer aggregation passed five tests and 25 assertions with mocked providers.
- Phases 16/20. `421181e6` adds the read-only `bin/rails baie:acceptance_report`. On corpus v1 the seed rules scored 108/111 on both eligible intent and explicit first-pass planning across 145 held-out commands. Both miss 98%. Zero false mutation plans and zero foreign account references were observed. The 79 candidate entity cases leave 721 to reach 800. Independent record-level accuracy has no measured denominator for its 99% gate. The command stores no cases or labels, uses integer acceptance comparisons, and cannot approve a release. Two regression tests passed 13 assertions.
- Latest installation observation at main build 1077 had the Development service running build 1072 with Web and identity returning HTTP 200. The desktop stayed open on build 938 with 1072 staged. Stable remained build 179. Owner decisions D01–D06 are still open.

### Subscription checkpoint at 85%

The dedicated task monitor confirmed 85% weekly usage at 12:55 UTC, with no five-hour reading and a balance of 65.25306. New agent launches stopped. The independent researcher delivered a handoff on exact thresholds, privacy scope and deployment evidence. The primary agent owns implementation and final verification. The monitor remains on the 90% stop condition. No Production operation or paid evaluation is authorized.

| Scope | Verified change and remaining acceptance |
|---|---|
| Regression | 442 local Rails tests passed 3,276 assertions. Four client suites passed 18 tests. The subsequent 32-test focused verification passed 226 assertions. These are overlapping runs. |
| Evaluation and promotion | `6384a649` protects sealed, combined and default evaluator output and newly stored runs while preserving synthetic diagnostics. Historical evaluation records have not been migrated. `eedb6637` uses exact matched counts and a single shadow snapshot. `71a6d8e2` selects unevaluated candidates before limiting work, records both transitions atomically, and allows a read rule past a mutation rule awaiting administrator approval. Eighteen focused tests passed 111 assertions. |
| Entity resolution | `b0416933` keeps longer merchant names distinct from embedded Latin aliases and retains recognized multilingual names. The offline parser and sealed-gate suite passed 32 tests and 228 assertions. The separate entity inventory and measured command thresholds remain open. |
| Founding Member and privacy | `0beadefb` suppresses rewarded invitations for service failures, consent or safety refusals and invalid mandatory answers. A two-owner HTTP regression covers the same request UUID with different diagnostics and entitlements. `0e010fed` confines routine command confirmations and corrections to the originator. An installation-wide switch cannot supply separate contributor consent. Historical unreviewed samples are excluded from global generation; the normal curated path still works. `575ca111` enforces existing shared sample expiration dates and clears residual previews when the old plan is already empty. Fifty-three privacy, conversation and protocol tests passed 590 assertions. |
| Operation | At local main build 1084 the observed Development Web and identity services returned HTTP 200 on staged build 1078. Desktop 938 and Stable 179 remained as before. Remote worker verification, native restart history and Production approval remain open alongside D01–D06. |

### Financial evidence, permission changes and evaluation confidentiality

- Phases 10–11. `e5fa7660` serializes concurrent updates to the same rule version family and saves the creation event in the candidate transaction. A failed event can be retried. Two independent database connections produced one candidate and one creation event. The generator, lifecycle and promotion tests passed 17 tests and 104 assertions.
- Phases 13–14/18. `0258dc66` separates book-wide risk totals from an invoice/customer response and returns the matched classification for a closed invoice. `8385f586` enforces tool selector types and redacts sensitive transaction descriptions and account labels. `c8597dec` reports truncated financial result sets so a displayed page cannot silently stand in for the book. A scoped 60-test run passed 389 assertions; ten multi-currency tests passed 45 assertions. `af0795c3` rechecks the stored permission before financial tool reads and before provider admission on each Ask Billie financial round. Revoking on another client stopped the next round before transport. The relevant 53 tests passed 367 assertions.
- Phases 16–17/19. `0556fc32` emits content-free, monotonic gateway duration and time to first streamed text, including missing first text on a nonstreamed or refused request. The local suite passed 52 tests and 352 assertions. These are gateway observations rather than billing measurements or device render timings. `0bb31002` binds paired model reports to opaque tokens of version and labeled input. Dry-run v2 returned ten tokens; no expected labels, original case IDs or prompts were emitted. Five comparison tests passed 37 assertions. Fourteen Universal client suites passed 107 tests.
- Phases 30/34. `aec5ba6c` adds isolated multi-grant projection with atomic failure, replay, partial consumption and full reversal; seven ledger/policy tests passed 35 assertions. No commercial policy or durable posting was activated. D01–D06 remain in the owner queue.

At the build 1095 observation, Development Web and identity returned HTTP 200 on the staged build 1090. Desktop 938 remained open, Stable was build 179. Weekly usage reached 88% at 13:04 UTC. No five-hour window was present, and the reported credits balance was 65.25306.

### Readiness check and paused-work handoff preparation

The phase register has 40 ordered phase entries and 22 master deliverables. The research directory contains fourteen numbered reports and twelve workstream briefs. D01–D06 are outstanding. Repository coordination still shows a separate owner of the schema file.

`9d95af28` adds `bin/rails baie:check_acceptance`. The offline check exited 1 as intended, with twelve open gates: two accuracy targets, the unmeasured 99% entity target, the 800-case requirement and eight external evidence gates. The seed parser's zero false mutation plans and foreign account references cannot establish system-wide execution safety. `678f79ea` makes the command interpreter preserve missing token or cost evidence across a repair and its original request. Six focused Rails tests passed 54 assertions. Independent local checks passed four economics simulations, six cloud configuration tests and one attended-worker CLI test.

At 89% weekly usage the focused gate checks had completed. The first 465-test integration sweep saw one failure from loading the old expected report keys before the version-two reporter; its actual output included the two new gate fields. The fresh focused test passed, and a clean integrated rerun started with the current source. The dedicated monitor continues to watch for 90%. All implementation changes through `678f79ea` are committed on local main.

The clean local integration rerun passed 467 Rails tests and 3,484 assertions with zero failures, errors or skips. The 120-parse timing sample including context construction recorded p50 5.5 ms, p95 8.6 ms and p99 9.4 ms; earlier high-load regressions remain relevant. Fourteen client suites passed 107 tests. These verification runs used local fixtures or mocked transports. At local main build 1104, Development served build 1096 with Web and identity returning HTTP 200. Desktop build 938 remained open. The 98%/99% accuracy, complete release evidence and owner-controlled decisions remain open.

### PAUSED — subscription threshold

At 13:08:45 UTC on 2026-12-03 the current-task telemetry reported 90% of the weekly subscription window. The five-hour window was unavailable. Reported credit balance remained 65.25306. Task implementation, research and the dedicated monitor have stopped. Resume only on explicit owner instruction. All accepted source changes and the 467-test and 107-client-test results are committed. The pending owner queue D01–D06 and twelve open readiness gates remain in force. On resumption, verify the installed Development revision, check the final working-tree TypeScript result, and continue authorized, unblocked phases from this register.
