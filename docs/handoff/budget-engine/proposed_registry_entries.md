# Proposed Billie Command registry entries for budget.allocate / budget.transfer / budget.set_goal

For the Billie Command owner (`billieweather-eb`/`claude-3387de7f` per `.git/billie-coordination/DEMO_MASTER.md`)
to review — not applied by this session. `app/services/billie_command/registry.rb` is not currently
claimed, but per the owner's "Architecture Correction"/"Coordination with the Concurrent Billie NLP
Development" instructions this session does not edit it directly even while unclaimed; see
`docs/architecture/budget-engine.md` §7. `budget.create`, `budget.update`, `budget.query`, and
`budget.delete` already exist and already delegate to `Finance::BudgetActions` (the last one added
organically by the Billie Command owner itself, reading the integration contract in
`app/services/finance/budget_actions.rb`'s trailing comment — see commit `52c2a151`).

These three are new capabilities for the methods beyond today's single spending-limit shape, so they
also depend on `docs/handoff/budget-engine/migration_draft.md` landing first (the `method`/`status`
columns and the `finance_budget_allocations`/`finance_budget_goals` tables don't exist yet). Nothing
here can be wired up for real until then; this is the prepared integration surface so wiring is fast
once both sides are unblocked.

## `budget.allocate` — set/adjust one category or envelope line within a budget

```ruby
Command.new(id: "budget.allocate", type: "action", risk: "medium", undo: "reversible", handler: "BudgetAllocate", module_id: "budgets",
  description: "Set or change one allocation line (category/envelope/percentage/zero-based) within an existing budget.",
  params: [P.new(name: "budget_id", type: "record_id", required: true), P.new(name: "label", type: "text", max: 60, required: true),
    P.new(name: "amount", type: "decimal", required: true), P.new(name: "kind", type: "enum", values: %w[spending savings debt])],
  examples: ["Set my dining envelope to $400", "把购物分配改成200美元"]),
```

Handler contract (`Finance::BudgetActions` side, not yet built — needs `finance_budget_allocations`):
`allocate(budget_id, label:, amount:, kind: nil)` returning the same `Result` shape as `create`/`update`
(`Data.define(:ok, :budget, :errors)`, or a sibling `Result` with the allocation row); reuses
`Finance::BudgetEngine.reallocate_envelopes`/`.category_budget_summary` for the actual math, same as
`budget.create`/`.update` reuse `Finance::BudgetActions` today.

## `budget.transfer` — move funds between two envelopes/allocations

```ruby
Command.new(id: "budget.transfer", type: "action", risk: "medium", undo: "reversible", handler: "BudgetTransfer", module_id: "budgets",
  description: "Move an amount from one envelope/allocation to another within the same budget, without changing total spend.",
  params: [P.new(name: "budget_id", type: "record_id", required: true), P.new(name: "from_label", type: "text", max: 60, required: true),
    P.new(name: "to_label", type: "text", max: 60, required: true), P.new(name: "amount", type: "decimal", required: true)],
  examples: ["从购物挪100美元到餐饮", "Move $50 from Shopping to Groceries"]),
```

Handler contract: `Finance::BudgetActions#transfer(budget_id, from_label:, to_label:, amount:)`, built on
`Finance::BudgetEngine.reallocate_envelopes` (already implemented and tested — §6.2 of
`packages/finance-core/test/budget.test.ts` and `test/services/finance/budget_engine_test.rb`); only the
persistence side (writing the two allocation rows) is missing, blocked on the same migration.

## `budget.set_goal` — create/update the savings goal attached to a budget

```ruby
Command.new(id: "budget.set_goal", type: "action", risk: "medium", undo: "reversible", handler: "BudgetSetGoal", module_id: "budgets",
  description: "Set or change the target amount and (optionally) target date for a goal-based budget.",
  params: [P.new(name: "budget_id", type: "record_id", required: true), P.new(name: "target_amount", type: "decimal", required: true),
    P.new(name: "target_date", type: "date")],
  examples: ["婚礼基金目标定为五万美元，明年六月前", "Set my emergency fund goal to $10,000"]),
```

Handler contract: `Finance::BudgetActions#set_goal(budget_id, target_amount:, target_date: nil)`, reusing
`Finance::BudgetEngine.goal_status`/`.estimated_completion_date` (already implemented and tested — §6.5)
for the read side; the write side needs `finance_budget_goals` to exist.

## Smaller addition: a `project` param on the existing `budget.create`/`budget.update`

`Finance::BudgetActions` has always supported a project-scoped budget (`scope: "project:ID"`); the
handler (`app/services/billie_command/handlers/budget_set.rb`, claimed by this session) already accepts
an optional `project` param and was exercised directly in
`test/services/billie_command/handlers/budget_handlers_test.rb` — it just isn't reachable from a real
conversation because the registry entries for `budget.create`/`budget.update` don't declare it yet. A
one-line addition to each (`P.new(name: "project", type: "record_id")`) unblocks that path without any
schema change at all — no dependency on the migration above, ready whenever `registry.rb` is free.
