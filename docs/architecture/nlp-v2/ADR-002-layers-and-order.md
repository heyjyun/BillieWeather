# ADR-002 — Layer order: the person, then accounting movements, then the business

Status: accepted (2026-12-08, campaign BW-F12).

## Decision

One line is read in this order, and the first layer that decides, wins:

| Layer | What | Where |
| --- | --- | --- |
| L0 | The person's own rules: remembered corrections (`MerchantRule`) and personal entries given to the engine | categorizer, `FinancialNlp({ overrides })` |
| L1a | Accounting movements recognized from wording: fees, interest, tax, payroll, card payments, loan payments, cash, investments, transfers; "recognized, deliberately no category" for person-to-person payments and checks | `semantics.json`, `institutions.json` |
| (existing) | Structural recognition by the shape of the row: `TRANSFERS`, `Domain.infer_kind` | unchanged |
| (existing) | Approved personal learning and reviewed public overrides (`Finance::Knowledge`) | unchanged |
| L1b | The business, by exact name | `merchants.*.json` |
| L2 | The business by approximate name (written together, OCR confusions, one or two edits), then descriptive terms | `merchant.ts`, `terms.json` |
| L3 | Context applied throughout: direction of the money, kind of account, refund wording | `classify.ts` |
| (existing) | Keyword lists, public gap-filling knowledge, regional rules | unchanged, as a fallback |
| L4 | A model, for what is still undecided; its answer is a proposal a person approves | `Finance::AiCategorizer` (unchanged) |
| L5 | Learning from corrections, which comes back in through L0 | ADR-004 |

## Why accounting movements come before the business

Filing a card payment, a transfer between a person's own accounts or an ATM withdrawal as spending counts
the money twice; filing a bank fee as a transfer hides it. These lines are recognized by their wording, not
by who the counterparty is, and a wrong answer distorts totals instead of one category. So they are decided
first, by a short reviewed list, and nothing below can re-file them. Two guards keep the list honest:

- A rule can be `soft` (a bare "transfer", a bare "fee") and then gives way to a recognized business or a
  descriptive term: "PLANET FITNESS CLUB FEES" is the gym.
- Only these rules may file into the Transfers subtree or into Income. A merchant entry or a descriptive
  term cannot (the validator enforces it), so a lexicon edit cannot take spending out of the totals.

Money in is a purchase category only as a refund: on a card account, or when the line says so. Otherwise
the engine gives no category and the existing structural step decides (income, or a transfer).

## Why exact before approximate, and business before terms

A name is stronger evidence than a word that describes a trade, and an exact name stronger than an
approximate one; the scores follow that order (ADR-003). The exceptions are explicit in the data: a
retailer across categories (`yields`), a brand that is also an ordinary word (`w`), and a one-word brand
followed by a different trade ("CHEVRON STREET TAVERN"), where the description decides.

## Two ports, one behaviour

The engine exists in TypeScript (the clients work offline) and Ruby (the server imports). The TypeScript
engine writes `packages/finance-core/fixtures/nlp/engine-cases.json` (about 1,200 lines with their full
answers); the Ruby test replays it and must match field for field. A change on one side without the other
fails a test suite.
