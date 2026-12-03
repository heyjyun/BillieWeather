# Current-task owner decision register

Scope is the BAIE expansion from Development build 935 and its feedback, learning and credit research. A waiting item blocks only the listed dependent operation. Continue all other permitted work. Revisit an item when new evidence or an owner decision changes it; do not repeat requests.

| ID / status | Decision and affected files | Options and recommendation | Risk and dependency |
|---|---|---|---|
| D01 · WAITING_FOR_OWNER | Approve integrated design before new feedback/rewards implementation. Research directory, BAIE master program, future Rails migrations. | Approve the integrated proposal, narrow it, or request revisions. Submit after cross-review. | Premature implementation can split reward and consent contracts. Research, review and existing regression work proceed. |
| D02 · WAITING_FOR_OWNER | Activate commercial credit pricing, paid features or expiry. Future credit pricing configuration and redemption endpoints. | Keep disabled (recommended); later authorize a bounded pilot or broader launch. | Financial and commercial exposure. Ledger design and synthetic scenarios proceed. |
| D03 · WAITING_FOR_OWNER | Authorize paid model evaluation. Existing BAIE live evaluation task and provider bindings. | Use offline fixtures now (recommended); authorize a separate synthetic run with an explicit spending ceiling later. | Mock results cannot measure live quality or real task cost. No paid calls authorized. |
| D04 · WAITING_FOR_OWNER | Final reward schedule and caps. config/billie_credits/rewards.v1.json and future claim policy. | Use suggested integer weights only for simulations and potential quotes; calibrate against validation effort, duplicate rate and redemption before issuance. | Weights could reward volume or disclosure; authorization depends on economic analysis and reviewer capacity. |
| D05 · WAITING_FOR_OWNER | Global improvement with attachments: authorize retention periods and eligible material. Future consent/retention configuration and file processor. | Default to no global export, accept structured anonymized cases first; consider a separately consented, reviewed attachment pilot. | Financial data can survive imperfect redaction. Private feedback design and deletion tests proceed. |

## Engineering dependencies

The db/schema.rb coordinator claim belongs to the receivables workstream. This is a dependency, not an owner decision. Do not override it. No remote push, Production release or commercial activation has been authorized. Founding membership exclusivity is already decided; ordinary reports require no membership. Reversible choices such as using existing owner-scoped commands and application-owned state are delegated to engineering.

D01 is a research-to-implementation gate only for newly proposed systems. Routine work on the existing BAIE program and integration of already completed commits remain authorized. Under D04, trade off reward caps against measured contribution usefulness and reviewer load. No user is required to provide documents to qualify for basic feedback.
