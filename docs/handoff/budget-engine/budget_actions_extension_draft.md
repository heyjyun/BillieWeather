# Draft: `Finance::BudgetActions` extension for allocate/transfer/set_goal/lifecycle

**Status: sketch only, not verified — cannot be tested until `migration_draft.md` lands**, since it
needs model classes (`Finance::BudgetAllocation`, `Finance::BudgetGoal`, `Finance::BudgetRevision`)
backed by tables that don't exist yet. Written now so the session that resumes Budget Engine ownership
after the migration lands (see `README.md` "Ownership") has a concrete starting point instead of a
blank page. Not committed as real `.rb` files for the same reason as `migration_draft.md` — this is
reference text, not live code, and should not be mistaken for implemented functionality.

This sketch reuses `Finance::BudgetEngine`'s existing, already-tested pure functions
(`reallocate_envelopes`, `goal_status`, `estimated_completion_date`) for the actual math — only the
persistence (reading/writing the new tables) is new here.

```ruby
# Added to Finance::BudgetActions (app/services/finance/budget_actions.rb) once the migration lands.
# Mirrors the existing create/update/delete/query methods: plain values in, a Result (or a sibling
# Data.define) out, no ActionController dependency.

AllocationResult = Data.define(:ok, :allocation, :errors) do
  def initialize(ok:, allocation: nil, errors: []) = super
end

def allocate(budget_id, label:, amount:, category: nil, kind: nil)
  budget = @user.finance_budgets.find(budget_id)
  allocation = budget.budget_allocations.find_or_initialize_by(label: label)
  before = allocation.persisted? ? {planned_amount: allocation.planned_amount.to_s("F")} : {}
  allocation.assign_attributes(planned_amount: normalize_amount(amount), category: category, kind: kind)
  if allocation.save
    record_audit(before.empty? ? "create" : "update", budget, before: before, after: {planned_amount: allocation.planned_amount.to_s("F")})
    AllocationResult.new(ok: true, allocation: allocation)
  else
    AllocationResult.new(ok: false, allocation: allocation, errors: allocation.errors.full_messages)
  end
end

def transfer(budget_id, from_label:, to_label:, amount:)
  budget = @user.finance_budgets.find(budget_id)
  rows = budget.budget_allocations.where(label: [from_label, to_label]).index_by(&:label)
  return AllocationResult.new(ok: false, errors: ["allocation_not_found"]) unless rows[from_label] && rows[to_label]
  # Finance::BudgetEngine.reallocate_envelopes takes/returns plain hashes - adapt at the boundary
  # rather than teaching the pure function about ActiveRecord.
  plain = rows.values.map { |r| {label: r.label, allocated: r.planned_amount, spent: BigDecimal("0")} }
  updated = Finance::BudgetEngine.reallocate_envelopes(plain, from_label: from_label, to_label: to_label, amount: BigDecimal(amount.to_s))
  Finance::Budget.transaction do
    updated.each { |u| rows[u.fetch(:label)].update!(planned_amount: u.fetch(:allocated)) }
  end
  record_audit("transfer", budget, before: {}, after: {from: from_label, to: to_label, amount: amount.to_s})
  AllocationResult.new(ok: true)
end

GoalResult = Data.define(:ok, :goal, :errors) do
  def initialize(ok:, goal: nil, errors: []) = super
end

def set_goal(budget_id, target_amount:, target_date: nil, frequency: nil)
  budget = @user.finance_budgets.find(budget_id)
  goal = budget.budget_goal || budget.build_budget_goal
  before = goal.persisted? ? {target_amount: goal.target_amount.to_s("F"), target_date: goal.target_date} : {}
  goal.assign_attributes(target_amount: normalize_amount(target_amount), target_date: target_date, frequency: frequency)
  if goal.save
    record_audit(before.empty? ? "create" : "update", budget, before: before, after: {target_amount: goal.target_amount.to_s("F"), target_date: goal.target_date})
    GoalResult.new(ok: true, goal: goal)
  else
    GoalResult.new(ok: false, goal: goal, errors: goal.errors.full_messages)
  end
end

# Lifecycle (status column added directly to finance_budgets by the migration - no new table).
LIFECYCLE_TRANSITIONS = {
  "draft" => %w[scheduled active archived],
  "scheduled" => %w[active archived],
  "active" => %w[paused completed archived],
  "paused" => %w[active archived],
  "completed" => %w[archived],
  "archived" => []
}.freeze

def transition_status(budget_id, status:, reason: nil)
  budget = @user.finance_budgets.find(budget_id)
  allowed = LIFECYCLE_TRANSITIONS.fetch(budget.status, [])
  return Result.new(ok: false, errors: ["invalid_transition: #{budget.status} -> #{status}"]) unless allowed.include?(status)
  before = audit_values(budget)
  budget.budget_revisions.create!(changed_by: @user, snapshot: audit_values(budget), reason: reason)
  budget.update!(status: status)
  record_audit("update", budget, before: before, after: audit_values(budget))
  Result.new(ok: true, budget: budget)
end
```

## Open questions to resolve when this is actually implemented (not answered by this sketch)

- Whether `allocate`/`transfer` should validate that the sum of allocations never exceeds the parent
  budget's `amount` (zero-based budgeting, §6.4, requires "fully allocated"; envelope budgeting, §6.2,
  does not) — likely needs a `method`-conditional check, not a blanket rule.
- Whether `finance_budget_revisions` should be written on every mutating action (create/update/delete/
  allocate/transfer/set_goal/transition) or only on lifecycle transitions as sketched above — the
  migration's own comment calls it "snapshot-based rather than full event sourcing," which suggests
  selective use, but the exact policy isn't decided yet.
- Associations (`has_many :budget_allocations`, `has_one :budget_goal`, `has_many :budget_revisions`,
  `belongs_to :parent_budget`, `has_many :child_budgets`) need adding to `Finance::Budget`
  (`app/models/finance/budget.rb`) — not sketched here since that file's current validations/scopes
  would need a careful read first, not a guess.
