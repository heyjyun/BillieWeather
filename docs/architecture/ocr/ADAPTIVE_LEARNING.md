# OCR Stage H7: adaptive learning from user corrections

Code: `packages/finance-core/src/docintel/learning/`. Tests: `packages/finance-core/test/docintel/learning/`.
Pure TypeScript, deterministic, no network, no model training. Timestamps are passed in; nothing reads a clock or a file.

## Data model

- `CorrectionEvent`: `id`, `userId`, optional `accountId`, `signature`, `kind`, `value`, `previous`, `source` (`user_confirmed` | `user_corrected`), `at`.
  Kinds: `date_order`, `book_currency`, `decimal_mark`, `sign_frame`, `doc_type`, `merchant_alias`, `row_rejected`.
- `AdaptiveState`: `{ version: 1, userId, events, revoked }`. Append-only; a revoked event stays for audit and counts for nothing.
- `layoutSignature(document)`: `L1-` plus an FNV-1a hash of the layout only: document type, ordered column roles with
  positions quantised to 1/20 of the page width, normalised alphabetic header words, script class, whether a header was found,
  page shape. No amount, date, description, name or account number enters it (tested).
- `LearnedHint`: `kind`, `value`, `scope` (`account` | `user`), `support`, `contradictions`, `eventIds` (the events that justify it).

## Activation rule

For one (signature, kind) in a scope, per value: `support` = live events with that value; `contradictions` = live events
with another value recorded after the value's oldest support (order = position in `events`, not the timestamp).
A hint is active when `support >= 2` and `support - contradictions >= 2`. Consequences: one correction never activates;
a contradiction switches the hint off; it needs support to exceed the contradictions by two again. If two values tie on the
net, nothing activates. Account-scoped evidence outranks user-scoped: if the account has any evidence for the kind,
only the account's verdict counts (even "none"); otherwise all of the user's events for that signature are pooled.

## Applying hints

`analyzeWithLearning` analyses once without hints, computes the signature, fetches hints and applies a hint only where the
document is ambiguous or silent: `date_order` only with issue `date_order_ambiguous`; `book_currency` only when the currency
is ambiguous, unknown or evidenced only by `book_currency_default`, and then through the weak `deviceCurrency` channel,
never `currency` (the "chosen by person" channel); `decimal_mark` only with `decimal_ambiguous`; `doc_type` only with a
review-level `doc_type_uncertain`. A choice the person made in the options always wins. `sign_frame`, `merchant_alias`
and `row_rejected` are stored and surfaced as hints but are not applied at analysis time (reason `not_applicable_at_analysis`).
Every hint is returned either in `hintsApplied` or in `hintsIgnored` with a reason.

A hint never upgrades an H2 safety decision: a book currency stays `book_currency_default` evidence, so the strict policy
keeps the currency dimension weak and no transaction becomes `verified_candidate` (tested). `ledgerWriteAuthorized` stays false.

## Never learned

Amounts, dates of individual transactions, descriptions, anything from another user, anything that overrides what the document
itself states. A signature from one user is never consulted for another: `hintsFor` returns nothing for a foreign scope,
`record` and `importState` refuse foreign events, and `InMemoryStorage` keeps one state per user (copies in and out).

## Privacy, deletion, export, rollback

State holds layout hashes, small enumerated values (an order, an ISO currency, a mark) and ids. `reset(state, filter?)` deletes
by account, signature, kind or everything; `revoke(state, id)` rolls back one correction; `exportState` gives JSON with fixed
key order (byte-identical for equal states); `importState(json, userId)` validates version, shape, and that every event belongs
to that user.

## Limits

- Signatures follow the template: a bank that prints a different header per language, or a column that moves, gives a new
  signature and starts from zero. Measured: statements of one family often have several signatures; receipts and invoices have few.
- Learning is only as good as the corrections: two identical wrong corrections activate a wrong hint until contradicted or revoked.
- Hash collisions (32 bit) are possible in principle; the hint then applies only where the document is itself ambiguous.

## Deferred

- Persistent storage. A persistent adapter needs a local SQLite migration (`clients/universal/src-tauri/migrations`), which is
  coordinated with other campaigns and was deliberately not written; only `InMemoryStorage` exists.
- UI: capturing corrections, showing why a hint applied (the event ids are available), revoke/reset/export screens.
- Wiring into the import flow and `analyze.ts`; this stage adds a wrapper only.
