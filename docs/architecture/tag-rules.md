# Standing tag rules (Finance::TagRule)

Closes the gap the Categories redesign (`c72f995a`, `95bf5257`, `f97376d0`, `825248dc`) deliberately
left open: `BillieCommand::Handlers::TagApply` used to only ever do a one-time bulk tag application and
explicitly refused to create a standing rule, because it needed a new migration. This is that migration
and the model/service/controller/NL layer built on it.

## Model

`Finance::TagRule` (`finance_tag_rules`, migration `db/migrate/20261203150000_create_finance_tag_rules.rb`):
one row = one tag + a condition (`merchant_key` and/or `category` and/or `bank_account_id` and/or
`project_id` — any combination, AND'ed, at least one required, enforced by a DB check constraint and an
app validation). Multiple tags under the same condition are multiple rows — the same "one row, not a
list" precedent `Finance::MerchantRule` already uses for merchant → category.

`merchant_key` uses the exact same normalization as `Finance::MerchantRule`
(`Finance::Categorizer.merchant_key`), so "the same merchant" means the same thing everywhere in this
system. `category` is validated against `Finance::Category.valid_for?` (any depth, never
`Uncategorized`), the same rule `Finance::MerchantRule#category_is_known` already applies.

`Finance::TagRuleSuppression` (`finance_tag_rule_suppressions`): "this person explicitly removed a
rule-added tag from this one transaction; don't silently re-add it." One row per (rule, transaction) —
`Finance::MerchantRule`'s "an explicit choice always wins" precedent, mirrored per *rule* rather than
per merchant, so a different rule that also produces the same tag is unaffected (tags are
independent/multiple, never exclusive — two rules may both apply to the same transaction and both
stick).

## Why tag rules are NOT inside `Finance::Categorizer#categorize`

A transaction's category is one value decided at categorization time (System 0 → learned knowledge →
AI). Tags are independent and multiple, and a rule's condition can reference the transaction's *final*
category/account/project — fields that may not even be settled yet while `#categorize` is still
deciding the category. Baking tag rules into `#categorize` would mean re-deriving every tag rule's
match every time a category is (re-)computed, from inside the one place that is only supposed to be
about choosing a category — a second, unrelated concern bolted onto the first.

Instead, `Finance::TagRuleApplier` is its own post-categorization step, matching transactions by their
current, final fields:

- **After import**: `Finance::StatementImporter.finish_import!` (called by both the single-file path and
  `Finance::ImportBatch#finish!`) already re-runs `Categorizer.recategorize_uncategorized!` once per
  import; `TagRuleApplier.apply!(user:)` runs right after it, so freshly imported rows pick up standing
  tag rules the same pass newly learned merchant categories do.
- **On rule create/edit/reactivate**: `Finance::TagRulesController` calls `TagRuleApplier.apply!` with
  just the one changed rule, immediately sweeping every already-booked matching transaction — the same
  way `Finance::MerchantRule.remember!` retroactively re-files other Uncategorized rows from the same
  merchant.
- **From `tag.apply`'s "always" path** (see below) — same reasoning, same call.

**Known gap**: a manual single-entry create/edit (`Finance::Ledger#create` / `#update`) does not sweep
rules synchronously, because `app/services/finance/ledger.rb` was claimed by another session
(`claude-1b37c565`) for this task's entire run and editing it was out of bounds. Re-opening any rule
(even toggling it off and on) or the next import picks those up. Whoever next has `ledger.rb` free
should add a `TagRuleApplier.apply!(user:, scope: Transaction.where(id: entry.id))` call after a
create/update commits, scoped to just that one entry for cheapness.

## Audit + undo

`Finance::TagRuleApplier.apply!` writes one `Finance::AuditEvent` per transaction it tags, all sharing
one `batch_id`, `actor: "rule"`, `action: "batch_update"` — the exact fields/shape
`Finance::Ledger#apply_ai_categories` already uses for its own "a rule changed N things automatically"
batches (reusing the existing `"rule"` actor and `"batch_update"` action from
`packages/finance-core/schema/financial-schema.json`'s enums rather than adding new ones, since that
file and `app/models/finance/domain.rb` were claimed throughout this run). Undo goes through the
existing, **unmodified** `Finance::Ledger#undo_batch` — it already knows how to restore a transaction's
`tag_ids` from an audit event's `before`/`after`, so there is no separate undo path to write or
maintain.

## `tag.apply`'s "always" — explicit, never inferred

`BillieCommand::Handlers::TagApply` keeps its default (no `always` param, or `always: "no"`) behavior
byte-for-byte: a one-off bulk tag of the transactions matching right now, same as before this task.

`always: "yes"` must be an explicit statement from the person (registry.rb's param description tells
System 1 never to infer it from phrasing alone). When set, in addition to the one-off tag:

1. The handler checks whether every matched transaction shares one `merchant_key`. `query` is a free
   text ILIKE search across description/original_description/merchant name (`EntityResolver#transactions`)
   — not itself a merchant condition — so it can match several unrelated merchants. Building a rule from
   an ambiguous match would silently apply to the wrong future transactions, so when the matched set
   spans more than one merchant key, **no rule is created**; the one-off tagging still happens, and the
   preview card says why (`card[:rule] = {requested: true, standing: false, reason: "ambiguous_merchant"}`).
2. When exactly one merchant key covers everything matched, it creates (or reuses, idempotently) a
   `Finance::TagRule` for that `merchant_key`, then calls `TagRuleApplier.apply!` for just that rule —
   which also sweeps every *other* currently-matching transaction, not just the ones inside this
   command's `period` (the rule has no period; it is about the merchant, going forward).
3. The preview card always includes `rule: {requested:, standing:, merchant_key:, reason:}`, so the
   one-off-vs-standing distinction is explicit in what the person confirms, never a guess from wording.
4. Undo removes the one-off tags, calls `Finance::Ledger#undo_batch` for the rule's own sweep batch (if
   one happened), and destroys the `Finance::TagRule` only if this command created it (an existing rule
   the person already had survives undo, exactly like `tag.apply`'s existing tag-reuse undo behavior).

## Explicit removal suppresses only that rule, only for that transaction

`Finance::TransactionsController#update`'s `tag_names` edit is a full replace
(`Finance::Ledger#dimensions`), so any tag id present before and missing after was explicitly removed.
`#suppress_removed_tag_rules` records a `Finance::TagRuleSuppression` for every currently-matching rule
that produces that tag, before the next `TagRuleApplier.apply!` run. A rule this person never actually
removed (a different rule, still producing the same tag, that happens to also match) is unaffected.

## Rule management surface — standalone, not wired into the Categories page this pass

`Finance::TagRulesController` (`config/routes/tag_rules.rb` + `config/initializers/tag_rules_routes.rb`,
additive files loaded after `config/routes.rb`, same pattern as `config/routes/categories.rb` /
`config/initializers/categories_routes.rb`) exposes a plain JSON CRUD API:

- `GET /app/finance/tag_rules` → `{tag_rules: [{id, tag_id, tag_name, merchant_key, category,
  bank_account_id, bank_account_name, project_id, project_name, active}, ...]}`
- `POST /app/finance/tag_rules` with `tag_rule: {tag_id, merchant_key?, category?, bank_account_id?,
  project_id?}` → the created rule, plus `{applied, rule_batch_id}` from its immediate retroactive sweep
- `PATCH /app/finance/tag_rules/:id` with any subset of the same fields (including `active`) → the
  updated rule, plus `{applied, rule_batch_id}` when it re-swept
- `DELETE /app/finance/tag_rules/:id` → `{id}`

This is intentionally its own controller/routes rather than new actions on
`Finance::CategoriesController` / `config/routes/categories.rb`: both of those, plus every other file in
the Categories page's frontend (`ManageCategoriesDialog.tsx`, `CategoriesPage.tsx`, `backend.ts`,
`model.ts`, `categoriesMessages.ts`, `web/categoriesBackend.ts`), were claimed by a concurrent session
(`claude-cat-live`) for this task's entire run. See
`docs/handoff/tag-rules/FRONTEND_AND_SYNC_HANDOFF.md` for exactly what a follow-up frontend pass needs
to wire up, and the current state of the Desktop-sync side.
