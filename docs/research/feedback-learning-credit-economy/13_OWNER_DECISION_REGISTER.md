# Current-task owner decision register

Scope is the BAIE expansion from Development build 935 and its feedback, learning and credit research. A waiting item blocks only the listed dependent operation. Continue all other permitted work. Revisit an item when new evidence or an owner decision changes it; do not repeat requests.

## Owner decisions of 2026-12-03 (final; supersede the rows below)

The owner's "Owner Decisions, Full Implementation and Production Deployment Directive" resolved all six items. Do not ask again.

| ID | Decision | Binding constraints |
|---|---|---|
| D01 · DECIDED | Feedback & Rewards is approved in full, **including Production deployment**. | Ordinary error reporting and reward eligibility are separate permissions. Answer & Earn is exclusive to Founding Members, enforced on the server. Production deploys once functional, security, privacy, migration and regression checks pass. No per-feature approval is needed unless an operation involves a separate business decision, unauthorized spending or material destructive risk. |
| D02 · DECIDED | The credit infrastructure is approved in full (wallets, balances, issuance, earned, promotional and future purchased credits, consumption, refunds and reversals, adjustments, history, settlement, idempotency, reconciliation, configurable pricing and expiration). It may deploy to Production. | Earned reward credits **do not expire by default**. No hardcoded prices and no fixed monetary conversion. **Real-money purchases or charges stay disabled** until the owner separately approves commercial terms. |
| D03 · DECIDED (spending not authorized) | Build the offline, deterministic, mocked, routing, security and cross-module evaluation, plus a small cost-controlled real-model smoke suite. | Do not consume commercial API credits without a spending authorization. Prepare the smoke suite for execution and keep offline accuracy separate from real-model performance. No new credentials or credit purchases, no model training. |
| D04 · DECIDED | All reward amounts and limits are configurable through administrative controls. | Use clearly labeled provisional values. Test fixtures and seeds must never issue rewards to real Production users. Final economics come later and do not block deployment. |
| D05 · DECIDED | There are two separate learning scopes. Personal learning is tenant-isolated and applies immediately. Global learning uses generalized, sanitized and consented patterns only. | Raw statements, receipts, screenshots, account identifiers and balances never enter the global corpus automatically. Requires consent, sanitization, de-identification, privacy validation, configurable retention with privacy-preserving defaults, withdrawal and deletion. The raw-attachment retention period is not fixed. Learning runs in the cloud independent of the desktop app, keeps the weekly cycle, and unvalidated feedback never rewrites Production instructions. |
| D06 · DECIDED | Persistent Ask Billie history across restarts and devices, plus **AI-mediated** personal memory. | No browsable memory database and no generic memory endpoint for clients. Memory is reached only through Billie via internal, authorized APIs, with provenance, update, forget, a retrieval audit, cross-device sync and retention. No hidden reasoning or secrets are persisted. Users can access, export, correct and delete their data. |

Remaining genuine owner items:
- authorization of real-model smoke-test spending (amount ceiling);
- final commercial terms and real-money purchases;
- final reward economics;
- the final raw-attachment retention period.

## Historical register (before 2026-12-03 decisions)

| ID / status | Decision and affected files | Options and recommendation | Risk and dependency |
|---|---|---|---|
| D01 · RESOLVED FOR DEVELOPMENT (2026-12-03) | The owner's takeover instruction directs implementation of contribution-reward settlement, the credit dashboard and all BAIE workstreams. Staged **Development** implementation proceeds. New systems stay behind feature flags that are off in Production, and Production activation still needs an owner instruction. The original request follows: Approve integrated design before new feedback/rewards implementation. Research directory, BAIE master program, future Rails migrations. | The integrated proposal and independent review were delivered. Recommended: approve the staged Development implementation in the roadmap. Alternatives: authorize selected waves or request design revisions. | Premature implementation can split reward and consent contracts. Research, review and existing regression work proceed. |
| D02 · WAITING_FOR_OWNER | Activate commercial credit pricing, paid features or expiry. Future credit pricing configuration and redemption endpoints. | Keep disabled (recommended); later authorize a bounded pilot or broader launch. | Financial and commercial exposure. Ledger design and synthetic scenarios proceed. |
| D03 · WAITING_FOR_OWNER | Authorize paid model evaluation. Existing BAIE live evaluation task and provider bindings. | Use offline fixtures now (recommended); authorize a separate synthetic run with an explicit spending ceiling later. | Mock results cannot measure live quality or real task cost. No paid calls authorized. |
| D04 · WAITING_FOR_OWNER | Final reward schedule and caps. config/billie_credits/rewards.v1.json and future claim policy. | Use suggested integer weights only for simulations and potential quotes; calibrate against validation effort, duplicate rate and redemption before issuance. | Weights could reward volume or disclosure; authorization depends on economic analysis and reviewer capacity. |
| D05 · WAITING_FOR_OWNER | Global improvement with attachments: authorize retention periods and eligible material. Future consent/retention configuration and file processor. | Default to no global export, accept structured anonymized cases first; consider a separately consented, reviewed attachment pilot. | Financial data can survive imperfect redaction. Private feedback design and deletion tests proceed. |
| D06 · WAITING_FOR_OWNER | Native Ask Billie history after app restart. Affects the native AskBilliePanel, aiConversation transport, device book store and history disclosure. | Preserve the current in-memory default and offer opt-in encrypted per-book local history (recommended), retain session-only history, or design a separately authorized cross-device store. Decide retention, clear and revocation behavior with the storage choice. | One account can own multiple local books. Current native messages have no book identifier and the permission covers question processing and access to website records. A user-wide cloud history could disclose one book’s conversations in another. Web history and native same-session behavior can proceed independently. |

## Engineering dependencies

The coordinator still reports an active claim on db/schema.rb held by a separate workstream. This is a dependency, not an owner decision. Do not override it. No remote push, Production release or commercial activation has been authorized. Founding membership exclusivity is already decided; ordinary reports require no membership. Reversible choices such as using existing owner-scoped commands and application-owned state are delegated to engineering.

D01 is a research-to-implementation gate only for newly proposed systems. Routine work on the existing BAIE program and integration of already completed commits remain authorized. Under D04, trade off reward caps against measured contribution usefulness and reviewer load. No user is required to provide documents to qualify for basic feedback.
