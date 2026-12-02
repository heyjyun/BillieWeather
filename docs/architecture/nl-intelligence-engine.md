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
  `credit_limit` set;
- facts without a column (available credit with its date, utilized credit, the cards and their settlement,
  instalments, "amount owed: unknown") are written to the account note, built on the server from validated values
  (never from client text). The desktop writes the same note (`facilityNote`);
- cards become `Finance::PaymentInstrument` rows when that table exists (the multi-currency ledger migration); until
  then they live in the note only.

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

## BAIE systems

| System | Role here |
| --- | --- |
| 0 Deterministic | schema and dependency validation, decimal money, derived values, permissions (tenant-scoped handlers), duplicate detection, idempotency, transactional execution |
| 1 Decision | Intent Router, entity classification (extractor), operation selection, confidence |
| 2 Generative | unchanged fallback when the router and System 1 cannot decide; its plans pass the same validation |
| 3 Reasoning | not invoked by these paths |

The lowest-cost path wins: the regression sentence, the hybrid budget example and account questions run without any
model call. Tests use no provider: System 2 is a mock that fails the test if it is called.

## Learning

- Confirmed plans: existing `confirmed` samples (sanitized templates only; withdrawn on undo).
- Preview edits: a **personal-only** `correction` sample whose label lists edited field names, deselected entity kinds
  and the intent kind, never values, balances, names or account identifiers. Never copied to the global pool.
- Cancelled previews are not negative labels (the reason is unknown); they remain the request's
  `confirmation_outcome = cancelled`. Execution success and failure remain the request's `execution_outcome`.

## Global operation registry

`operationRegistry.ts` lists, per module, each operation's fields, required fields, permission, confirmation policy,
preview component and handler per platform. Only operations with a handler are executable. Modules whose writes
have no handler (installments, receivables, fixed assets, recurring, reports, insights) are listed in
`NOT_EXECUTABLE` and are never offered as actions.

## Limits (2026-12-02)

- No Installment & Financing Engine exists yet; `installments: true` and the unknown facts are recorded so that
  engine can pick them up. No instalment records are created.
- Payment-instrument rows and per-currency subledgers depend on the multi-currency ledger migration (another session's
  work, not yet on `main`); until then cards are in the note only. Available credit has no column; it is in the note.
- The desktop ledger keeps one book currency: a description whose deposit account is in another currency is refused
  there (existing limitation); cards are not accounts and are not affected.
- The desktop global command bar does not use the Gateway; account creation from text on the desktop goes through the
  Accounts assistant.
- Extraction covers the institutions in `INSTITUTIONS` and Chinese/English phrasing; anything else falls back to
  System 2 (website, with consent) or the existing proposals.
