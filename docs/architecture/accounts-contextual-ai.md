# Accounts & Assets and its contextual AI

Status: implemented on `main` (December 2026). Applies to the website (`/app/accounts`) and to the desktop
client's Accounts page. Both render the same React page from `clients/universal/src/accounts`.

## Page

Top to bottom:

1. Header: "Accounts & Assets", a subtitle and a yellow **+ Add Account** button. There is no page-level
   Record Transaction button.
2. **One consolidated summary** (`AccountsPage.tsx` `Summary`). Net account assets is the primary figure.
   Financial assets, total liabilities and liquid assets follow. It also has a base-currency selector
   (website: `PATCH /app/fx`) and a show/hide balances toggle stored per person in `localStorage`. A
   composition bar appears only when the totals are complete.
3. **Let Billie organize your accounts** (`AccountAssistant.tsx`). Results appear inline, inside the card:
   no dropdown, popover, chat or modal.
4. **Quick Add** (`QuickAdd.tsx`). This is a dismissible card, not a page or modal. The form is on the left
   and a live preview on the right; on narrow screens they stack into one column with the form first. It
   never calls AI.
5. **The list** (`AccountTable.tsx`). It has search, filter, sort, custom order and a "more" menu, and four
   groups: Liquid, Financial, Liabilities, Other. Cash accounts and cash on hand are liquid assets; there
   is no separate cash section. When the table's own width is under 1060px (a container query, with a
   720px media query as the fallback), it becomes a compact list, so it never scrolls sideways.
6. Fixed assets: a link card. When fixed assets are held, the server renders the existing fixed-assets
   net worth summary instead. Fixed assets are never added to account totals.
7. Currency details (website): the existing FX position panel (`billie-fx.js`). It is collapsed under the
   one summary, so it does not compete with it.
8. Account drawer: opened from a row or from `#account-<id>`, with history kept. It shows fields, the
   balance (updated through the same command preview and confirm), recent entries and actions.

## Financial rules

- Net account assets = included assets − liabilities. A credit limit is never an asset.
- The totals come from the centralized FX service (`Finance::Fx::Portfolio`, through
  `AccountTableData#consolidated`). Only known balances are added. Three kinds of balance stay out of the
  totals, are counted, and the summary is marked incomplete:
  - unknown balances;
  - balances without an exchange rate;
  - imported accounts with no identified currency (`needsCurrency`).
- When nothing can be valued, every total is shown as "—", never $0.00.
- Accounts keep their own currency. Currency is independent of country or region.
- Accounts with no identified currency are never assumed to be in the book currency. This is the existing
  FX policy (`finance_fx_test`): the owner chooses the currency.
- Balances in Quick Add are what the person sees. For a liability that is the amount owed, stored as a
  negative amount.
- A typed balance (Quick Add, source `manual`) is an opening balance that later entries move, like the
  manual account form.
- A balance read from a document (text, screenshot, AI) is a dated snapshot.

## Shared NL engine, two presentations

The page's assistant and the global command bar use the same engine: `@nlae/core` with the definitions in
`@billie/commands`. The global bar keeps its own dropdown. The page uses `accountsRegistry()`: the nine
`accounts.*` actions plus `finance.balance`.

| Action | Kind | Server handler |
| --- | --- | --- |
| `accounts.find` (currency / type / group), `accounts.liabilities`, `accounts.stale`, `accounts.duplicates` | read | `Finance::SmartCommand::AccountHandlers` |
| `accounts.update_balance`, `accounts.rename`, `accounts.set_type`, `accounts.archive` | write, confirm, exact undo | same |
| `accounts.create` | write, confirm, undo | same, validated by `Finance::AccountCapture#attributes_for` |
| merge | not implemented | the assistant says so and lists possible duplicates |

The trusted manifest (`config/smart_command/web-manifest.json`) is generated from `webTrustedRegistry()`:
the web actions plus the account actions. Writes go through
`Finance::SmartCommand::Executor#preview`/`#execute`, which provides:

- a fingerprint check;
- `idempotencyKey` = `planId`;
- per-user scope (tenant HMAC);
- risk-based confirmation (anything that writes needs it);
- an undo token that works once and is refused when the account changed since.

Batch creation from sentences, screenshots or reviewed AI proposals uses `POST /app/accounts/capture`. It
is all-or-nothing, idempotent by key, refuses duplicates and can be undone while the accounts are unused.

## Interpretation order (`assistantModel.ts`)

1. A merge request: answered as unsupported.
2. Cash in several currencies ("300 USD and 2,000 JPY cash"): new cash proposals and balance updates.
3. "Move X to group Y": shows the types that would make it so. Groups are derived from types.
4. A strong engine plan (for example "My BoA balance is now $8,000"). A single plain number with no
   currency is the balance in the account's own currency (`withBareBalance`). Digits from the account's
   name or last four are ignored.
5. Account descriptions (`public/account-capture.mjs` `proposeAccounts`): editable proposals.
6. Any other engine plan, including clarifications ("which account?", "what amount?").
7. A learned pattern (below).
8. Otherwise, Billie AI when it is available (website), after the person agrees.

Every step shown in the step log is a real stage that happened. There are no percentages and no simulated
streaming. The assistant also:

- ignores a second submit while one is running;
- has Cancel (abort before anything is written) and Undo (after, only when the server gave a token);
- keeps the input after an error and retries with the same idempotency key;
- times out requests (30 s, 90 s for AI);
- announces progress in a polite live region.

## Learning

`LearningStore` keeps one pattern list per person and device (`localStorage`, key includes the tenant). A
pattern is the sentence's shape: numbers become `#`, account names and aliases become `@`, plus an action
id. It never stores values or names and is never shared between people.

A pattern is learned only after an AI-interpreted command was confirmed and succeeded, and only for
non-destructive actions (`LEARNABLE`). A later sentence with the same shape runs locally, through the same
preview and confirmation.

## AI fallback

The fallback reuses `POST /app/insights/agent` with `skill: "billie-accounts"`, which goes to
`Finance::AskBillie`, then `Ai::Agent` with `Ai::Tools`. The model sees only allow-listed, schema-checked
account tools. Reads run; writes only return proposals with a previewed plan and fingerprint. The browser
shows those proposals in the same review and the person confirms them through `/app/command/execute`. The
model never executes code or SQL and never writes directly. AI is offered only when
`Ai::Router.available?` and the person's Ask Billie permission allow it.

## Desktop client differences

The desktop backend is `localBackend.ts` over the SQLite ledger. Its limits:

- One book currency per device: other currencies are refused with a message, not converted.
- No server AI and no undo tokens.
- Learned patterns are per device.

Quick Add keeps its fields as a Manual Mode draft (`useDraftState`).

## Not included

- Bank connections: Connect Bank is shown disabled as "Coming soon"; no credentials are collected.
- Institution logos: generic type icons with the institution's initial; no remote logos.
- Account merge.
- Real balance history charts. The drawer shows real recent entries only.
