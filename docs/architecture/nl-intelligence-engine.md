# Billie Command: natural-language intelligence and execution

Status: implemented on `main` (2026-12-02). Extends [billie-command.md](billie-command.md) (protocol, Gateway,
System 1/2, safety) and [accounts-contextual-ai.md](accounts-contextual-ai.md) (Accounts & Assets assistant).
Nothing here is a parallel system: the router and the action language sit in front of the existing pipelines.

## What it does

Every natural-language request is classified by one **Intent Router** before any parser or model runs:

| Kind | Meaning | What happens |
| --- | --- | --- |
| `ANSWER` | information | read handlers run at once; no confirmation; nothing is written |
| `ACTION` | a change | structured plan → editable preview → confirmation → validated execution → persistence |
| `HYBRID` | a question and a change in separate sentences | the answer is shown first; the change waits in an editable preview |
| `CLARIFICATION` | materially ambiguous | one focused question (e.g. "add these accounts, or look up the ones you have?") |

Explicit wording beats context: "我有哪些信用卡？" is an answer even in the account-creation interface. Only when the
text has no explicit signal does the entry point decide; a declarative account description typed into Accounts &
Assets is `ACTION → account.create_batch`.

## Root cause of the account-creation regression

The sentence "招商银行有一个储蓄卡现在余额是338950.46，一个人民币信用卡和一个美元信用卡…实际欠款不知道咋说…总额度是170,000，
可用额度是99251.3。" returned "No liability accounts". In `clients/universal/src/accounts/assistantModel.ts` the shared
engine ran first and matched the keyword "欠款" to `accounts.liabilities` (status `ready`, score 1). `strong()`
accepted any read plan, so the read pre-empted the description path. The older description fallback
(`proposeAccounts`) would also have been wrong: it produced three credit cards (the anaphoric "信用卡里面…" became a
third card), lost the balance and had no notion of a shared line. Both are fixed: the router runs before the engine,
a read plan is used only when the router says `ANSWER`, and descriptions go through the new extractor.

## Components

| Layer | TypeScript (web + desktop) | Rails (trusted side) |
| --- | --- | --- |
| Structured Action Language `billie-actions/1` | `packages/billie-commands/src/intelligence/actionLanguage.ts` | `app/services/billie_command/intelligence/action_language.rb` |
| Intent Router | `intentRouter.ts` | `intent_router.rb` |
| Account-description extraction | `accountDescription.ts` | `account_description.rb` |
| account.create_batch plan ↔ persisted rows | `accountPlan.ts` | `ActionLanguage.capture_rows` |
| Global operation registry | `operationRegistry.ts` | `BillieCommand::Registry` (the executable allowlist) |
| Account-question answers | (engine + `accounts.find`) | `answer_planner.rb` |
| Relative budget changes | — | `budget_adjustment.rb` + `Handlers::BudgetSet` |
| Execution | `localBackend.createAccounts` (desktop) | `Handlers::AccountCreateBatch` → `Finance::AccountCapture` |

Both implementations run the same cases, `packages/billie-commands/fixtures/nl-intelligence-cases.json`
(`packages/billie-commands/test/intelligence.test.ts`, `test/services/billie_command/intelligence/fixtures_parity_test.rb`).
Change one side only together with the other; the parity test also checks that every executable web operation in the
TypeScript registry exists in the Rails registry.

## Structured Action Language (`billie-actions/1`)

Backend-independent JSON: decimal strings for money, ISO codes, ISO dates; no Rails, ActiveRecord or SQL concepts.

```
plan       {language, intent {kind, operation, confidence, reasons}, queries [], operations [], confirmation,
            clarification, system (0-3), idempotencyKey}
operation  {ref "op2", operation "credit_facility.create", entity, fields {name → {value, state, editable, note}},
            relationships [{type draws_on|settles_into|linked_to, target, detail}], dependsOn [refs], unknown [names],
            selected, result}
state      stated | inferred | derived | unknown | edited
```

- `unknown` is a real state: an unknown balance is `null`, never `0`, through preview, persistence and totals.
- Derived values (utilized credit = limit − available) are not editable and are recomputed after each edit. Utilized
  credit is never the amount owed.
- Editing (`editField`), selecting (`setSelected`) and validating (`validatePlan`) are pure functions: no model call.
  Deselecting a parent deselects its dependents; selecting a dependent selects its prerequisites; a selected card
  whose line is deselected is refused (`dependency_not_selected`).
- On the `billie-command/1.0` wire an operation travels as a flat string map (`ActionLanguage.flatten/expand`), so the
  existing protocol sanitization and validator apply unchanged.
- A model or parser only **proposes**; the trusted side expands, validates and maps each selected operation to a
  registered handler. Nothing in a plan is executed as code or SQL.

## account.create_batch (the regression case)

Extraction produces, for the regression sentence:

1. `account.create`: China Merchants Bank, savings, CNY (inferred from the institution, editable), balance 338950.46.
2. `credit_facility.create`: one shared credit line, CNY (the settlement currency), limit 170000.00, available
   99251.30, utilized 70748.70 (derived), amount owed **unknown**, shared, instalments yes. Instalment principal,
   interest rate, schedule, statement balance and card numbers are listed as unknown, never invented.
3. Two `payment_instrument.create`: the CNY card and the USD card, each `dependsOn` and `draws_on` the line; the USD
   card `settles_into` CNY, mode `partial`.

Persistence (`Finance::AccountCapture`, the Accounts assistant's own trusted path: all-or-nothing, idempotent by
key, duplicate refusal, audit events, undo while unused):

- the savings account and **one** credit-card account (the only liability), `balance_pending` (unknown owed),
  `credit_limit` set, no note text;
- `finance_credit_facility_profiles` (migration 20261203090000, `Finance::CreditFacilityProfile`): `shared`,
  `available_credit` + `available_credit_on` (NULL together when unknown), `outstanding_status` (`unknown`/`known`),
  `installment_status` (`unknown`/`present`/`none`), `source`. Utilized credit is derived (`#utilized_credit`, limit −
  available) and never stored or treated as the amount owed;
- one `finance_payment_instruments` row per card (multi-currency ledger, 9c0a2f7a), linked by
  `finance_credit_facility_instruments` (`Finance::CreditFacilityInstrument`) with the card's `currency_code` and
  `settles_into_currency` + `settlement_mode` (`full`/`partial`, NULL together);
- the account's currency subledgers (`AccountCurrencyLedger.ensure!`): the primary currency (`primary`) and each
  stated card currency (`user`), so a USD card is a USD position of the one line, not a second liability;
- owner-scoped composite foreign keys, check constraints and `ON DELETE CASCADE`: undo and account deletion remove the
  profile, links and cards; `account.query` returns the structured summary (`CreditFacilityProfile#summary`).

Desktop (`clients/universal/src/services/ledger.ts`): the same batch writes the card rows (`payment_instruments`) and
subledgers (`account_currency_ledgers`, SQLite migration 0017) in one transaction. The SQLite ledger has no profile
table yet, so available credit, instalments and settlement stay in the desktop account's note (temporary).

## Surfaces

- **Accounts & Assets assistant** (website and desktop, `AccountAssistant.tsx`): editable proposal cards with
  checkboxes, the credit line's limit/available/derived utilized/owed fields, cards nested under their line with
  dependency-aware checkboxes, facts kept unknown, a confirm button. Confirmation applies the edits to the plan, validates
  it again (`finalRows`) and saves the result; a hybrid question is answered above the cards. An explicit account
  question that the engine does not understand ("我有哪些信用卡？") is answered with `accounts.find`; a bare account word
  asks "add or show?".
- **Global command bar** (website, `CommandPanel.tsx` → `BillieCommand::Gateway`): `intent.classified` event, the
  `account_batch` preview rendered by `AccountBatchEditor`, edits sent with `POST …/confirm {token, edits}`. The Gateway
  first re-checks the original binding (stale-plan detection), then applies the edits, re-validates, executes the
  edited plan in one transaction and stores it (`plan.edited = true`).
- **HYBRID** ("上个月餐饮花了多少钱？下个月餐饮预算减少10%"): each sentence is understood on its own (System 1, else the
  answer planner; budget percentages by `BudgetAdjustment`). Reads run immediately and travel as `answers` in the
  confirmation payload. A relative budget change uses the existing budget, or, when none exists and the same request
  asked for last month's spending in that category, that spending as its base (`base: last_month_spending`, shown as
  the preview's `basis`). Decimal arithmetic, rounded half-up to cents.

Statement import, manual entry, Quick Add and the bank-connection entry points are unchanged.

## Conversation (multi-turn Answer → Action)

Requests carry an optional `context.conversation_id` (the command bar keeps one per tab, renewed after 30 idle
minutes). Each understood request is recorded in `billie_command_turns` (migration 20261203091000) as structured
discourse state, never text: `answers` (intent, metric, category, period, amount, currency), `read_steps`, `pending`
(the execution awaiting confirmation), `clarification` (the question and the operations it was about). Turns expire
after 30 minutes and are scoped to the signed-in person.

`Conversation::Resolver` (System 1) runs before the Intent Router and resolves, in order:

| Follow-up | Example (after…) | Result |
| --- | --- | --- |
| edit the pending preview | 可用额度改成10万 · 不要美元卡 · 币种改成美元 (after an account preview) | the same plan with edits; old preview cancelled |
| extend the pending preview | 再加一张工商银行储蓄卡 | new operations appended to the batch |
| answer an open clarification | 添加 / show (after "add or look up?") | the described accounts proposed, or `account.query` |
| act on an answered amount | 下个月预算就按这个数的90% (after "上个月餐饮花了多少钱？") | `budget.create` for 90% of that amount, same category |
| ellipsis on an answer | 交通呢？ · what about last month? | the same read with one slot changed |

Every result is an ordinary plan: validation, editable preview, confirmation, execution, undo. A superseded preview is
cancelled and can no longer be confirmed. Without a conversation id every request stands alone.

**Budget follow-ups** ("下个月预算就按这个数的90%"), audited 2026-12-02. Nothing is silently replaced by a default:

- amount: the **newest** answer only. If it is incomplete (unvalued foreign rows → no amount), Billie asks
  (`budget_basis_incomplete`) instead of falling back to an older amount;
- currency: the answer's currency must be the book currency budgets are kept in, else `budget_basis_currency`;
- scope: a category named in the follow-up wins, else the answer's category. An answer narrowed by merchant text
  (`filtered`, the text itself is not kept) is not turned into a whole-category budget: `budget_basis_filtered`;
- period: 下个月/每月/monthly → the monthly budget, 明年/每年/年度/yearly → the yearly one. The answer must cover one
  calendar month (or part of one) for a monthly budget, or one calendar year for a yearly one. Anything else asks
  (`budget_basis_period`) and is never rescaled;
- create vs update: `budget.update` when a budget for that scope and period exists, else `budget.create`;
- the card carries `basis` (answer amount, currency, period, category, factor) and `applies: every_month|every_year`.
  `Finance::Budget` has no single-month budgets, so "下个月" sets the recurring monthly budget, which also applies to
  the current month. The preview says so.

**Lifecycle and privacy.**

- TTL is a policy: `BILLIE_COMMAND_CONVERSATION_TTL_MINUTES`, default 30, clamped to 1..1440. Expired turns are never
  read. They are pruned on the person's next write and deleted by the daily retention job (`Observability::Retention`,
  Cloud Scheduler `billie-prod-command-retention`).
- Data epoch: a turn is readable only under the person's current finance data epoch (`finance_categories_seeded_at`,
  cleared by "Delete my financial data"). `Finance::DataDeletion` also deletes the rows (`BillieCommand::Turn` in
  `MODELS` since c882cfbc), and full account deletion cascades.
- Reset: `POST /app/command/v1/conversation/reset {conversation_id}` (the command bar's "New conversation") deletes that
  conversation's turns and cancels its pending preview. Only the signed-in person's own turns are reachable.
- Concurrency: an edit racing a confirmation (or another edit) of the same preview is refused with `preview_superseded`
  under the row lock, so a second preview is never built. Turn positions retry on a unique-index clash.

**Accounts assistant (desktop and web).** It keeps its conversation locally. While account proposals are open, a new
sentence is tried as a follow-up first: `followUp()` in `@billie/commands` applies the same pending-edit rules (change
a field, remove a card/account, add accounts). An edit that would make the plan invalid is reported, never applied.

## Capabilities (one contract)

`packages/billie-commands/schema/capabilities.json` is generated from `BillieCommand::Registry`, the executable
allowlist (`bin/rails billie_command:capabilities`; `fixtures_parity_test` fails when it is stale). It lists every
operation (kind, module, risk, confirmation, undo, parameters, examples), the action-language entities inside
`account.create_batch`, the intent kinds and field states, and per module the registered writes. The TypeScript
`operationRegistry.ts` derives from it; Ask Billie reads it through `billie_command_capabilities`; a Python backend would
read the same file. `schema/institutions.json` is the one institution vocabulary of both extractors.

`schema/platforms.json` is the platform matrix: the web (server) executes every registered operation. The desktop runs
only what its command bar maps to local actions (`desktopController.ts`) and what the Accounts assistant runs on the
local ledger. `capabilities.json` carries `platforms.{web,desktop}` per operation and `desktop_writes` per module;
`desktopCapabilities.test.ts` checks the matrix against the desktop's real executors, so a server-only operation
(budget.*, recurring.*, transfer.create, transaction.delete, forecast.run, …) is never advertised as desktop-executable.

Institutions: both extractors read the ONE canonical registry `packages/finance-core/schema/institutions.json`
(owned by Accounts & Assets; also `Finance::InstitutionDomain`). All localized names and aliases go into one pattern,
with short ASCII names matched as whole words.

**Ask Billie executes through Billie Command** (`Ai::CommandTools`, since 9a89aab2). Agent write tools are generated
from the registry (`billie_command_<id>`, the shape System 2 produces). `billie_command_text` hands the person's own
words to the deterministic engine (account descriptions → `account.create_batch`); System 2 is off there. Every call
goes through `Gateway#propose` (route `agent`):

- validation and the shared handlers;
- a preview with a one-time token that only the person's client receives, confirmed at
  `/app/command/v1/executions/:id/confirm` (edits and selection included);
- audit and undo.

Agent safeguards are kept: an agent never overrides a category the person set or locked, and a pending agent preview
is refused once agents are made read-only. SmartCommand manifest writes are no longer offered to agents. The
compatibility map is `SMART_WRITES`, and `accounts.set_type` has no registry operation, so it is not offered. The web
Insights chat and the Accounts assistant render these previews with the command bar's own cards. Read-only
conversations (global widget, client API) offer no write tools. `billie_command_capabilities` still answers "what can
be done".

## BAIE systems

| System | Role here |
| --- | --- |
| 0 Deterministic | schema and dependency validation, decimal money, derived values, permissions (tenant-scoped handlers), duplicate detection, idempotency, transactional execution; persistent knowledge: confirmed personal preferences (`billie_command_preferences`), structured credit lines, conversation turns |
| 1 Decision | Intent Router, conversation resolver (discourse state, not keywords alone), entity classification (extractor), operation selection, confidence |
| 2 Generative | unchanged fallback when the resolver, router and System 1 cannot decide; its plans pass the same validation; Ask Billie's agent reads the capability contract before proposing |
| 3 Reasoning | Ask Billie's advanced layer for open analysis; not invoked by these command paths |

The lowest-cost path wins: the regression sentence, the hybrid budget example and account questions run without any
model call. Tests use no provider: System 2 is a mock that fails the test if it is called.

## Learning

- Confirmed plans: existing `confirmed` samples (sanitized templates only; withdrawn on undo).
- Preview edits: a **personal-only** `correction` sample whose label lists edited field names, deselected entity kinds
  and the intent kind, never values, balances, names or account identifiers. Never copied to the global pool.
- Cancelled previews are not negative labels (the reason is unknown); they remain the request's
  `confirmation_outcome = cancelled`. Execution success and failure remain the request's `execution_outcome`.

## Global operation registry

`operationRegistry.ts` derives every operation from `capabilities.json` (above): fields, required fields, permission,
confirmation, preview component and handler per platform. Only operations with a handler are executable. Modules
without a registered write (currently fixed assets, installments, financing, receivables, forecast, reports, overview,
insights; tax until its commands land) are `NOT_EXECUTABLE` and are never offered as changes. `moduleWrites(module,
platform)` gives the writes per platform.

## Limits (2026-12-02)

- No Installment & Financing Engine exists yet; `installment_status = present` and the unknown facts are recorded so
  that engine can pick them up. No instalment records are created.
- Desktop credit lines are structured since e21a45d1 (SQLite 0019, `CreditFacilityStore`; legacy notes backfilled once).
  They are not synchronized: there is no desktop→web upload, and the web→desktop download does not carry payment
  instruments or profiles.
- Conversation: server-side turns for the command bar and Ask Billie's text tool; local follow-ups in the Accounts
  assistant. The desktop global command bar is single-turn (local executor, no Gateway).
- Desktop Ask Billie is read-only (`/api/client/v1/ai/ask`): its writes would need a local executor bridge.
- Ask Billie's legacy SmartCommand plans already issued before 9a89aab2 still confirm through `/app/command/execute`.
- `public/accounts-table.js` is rebuilt by its owner session; until then the web Accounts page bundle predates the
  Billie Command review and the follow-up support (the desktop app builds from source and has both).
- The desktop ledger keeps one book currency: a description whose deposit account is in another currency is refused
  there (existing limitation); cards are not accounts and are not affected.
- The desktop global command bar does not use the Gateway; account creation from text on the desktop goes through the
  Accounts assistant.
- Extraction covers the institutions in `INSTITUTIONS` and Chinese/English phrasing; anything else falls back to
  System 2 (website, with consent) or the existing proposals.
