module Finance
  # Structured, transport-agnostic budget actions: create, update, delete, query — the same
  # capabilities Finance::BudgetsController exposes over HTTP, and the integration surface for the
  # unified Billie NLP/Action Registry's budget capabilities (docs/architecture/budget-engine.md §7).
  #
  # This class has no ActionController and no billie_command dependency, only Finance::Budget/
  # Finance::AuditEvent, so either caller can use it: a controller action, or a future
  # BillieCommand::Handlers::Base#prepare/#execute pair. That handler wiring is not implemented here —
  # app/services/billie_command/* is owned and actively developed by another session (the unified NLP/
  # Answer-to-Action engine); duplicating or modifying it from this session would fork that
  # architecture instead of integrating with it. What's needed on that side to call in is the
  # "Integration contract" note at the bottom of this file.
  #
  # Every method takes/returns plain values (no param object parsing, no ActionController::Parameters)
  # so a conversational draft assembled over several turns can be handed to these methods directly
  # once it is structurally complete, exactly as the existing BudgetSet/BudgetQuery handlers already
  # do for the narrower category-only case they cover today.
  class BudgetActions
    Result = Data.define(:ok, :budget, :errors) do
      def initialize(ok:, budget: nil, errors: []) = super
    end

    def initialize(user)
      @user = user
    end

    # scope: "" (everything budget) | "category:<name>" | "project:<id>". Raises
    # ActiveRecord::RecordNotFound for a project id outside this user, same as every other
    # user-scoped `find` in this codebase (never leak another user's project ids as a validation error).
    def resolve_scope(scope)
      scope = scope.to_s
      if scope.start_with?("category:")
        {category: scope.delete_prefix("category:")}
      elsif scope.start_with?("project:")
        {project_id: @user.finance_projects.find(scope.delete_prefix("project:")).id}
      else
        {}
      end
    end

    # period/amount/alert_percent follow Finance::Budget's own validations (one_scope, amount bounds,
    # alert_percent 1..100, known period) — this method does not re-validate; it reports Budget's errors.
    def create(scope:, period:, amount:, alert_percent: nil)
      attrs = resolve_scope(scope).merge(period: period, amount: normalize_amount(amount))
      attrs[:alert_percent] = alert_percent if alert_percent
      budget = @user.finance_budgets.new(attrs)
      if budget.save
        record_audit("create", budget, before: {}, after: audit_values(budget))
        Result.new(ok: true, budget: budget)
      else
        Result.new(ok: false, budget: budget, errors: budget.errors.full_messages)
      end
    end

    # The scope (category/project) is set only at creation, matching the controller: callers that want
    # to change scope create a new budget and delete the old one, not update one in place.
    def update(id, period: nil, amount: nil, alert_percent: nil)
      budget = @user.finance_budgets.find(id)
      before = audit_values(budget)
      attrs = {period: period, amount: normalize_amount(amount), alert_percent: alert_percent}.compact
      if budget.update(attrs)
        record_audit("update", budget, before: before, after: audit_values(budget))
        Result.new(ok: true, budget: budget)
      else
        Result.new(ok: false, budget: budget, errors: budget.errors.full_messages)
      end
    end

    def delete(id)
      budget = @user.finance_budgets.find(id)
      before = audit_values(budget)
      budget.destroy!
      record_audit("delete", budget, before: before, after: {})
      Result.new(ok: true, budget: budget)
    end

    # Each budget's status as of `on` (today by default), the same computation the Budgets page and
    # BillieCommand::Handlers::BudgetQuery use (Finance::Budget#status_on).
    def query(on: Date.current, category: nil)
      tree = Finance::CategoryTree.new(@user)
      month_start = Finance::Book.default_for(@user).month_start_day
      budgets = @user.finance_budgets.includes(:project).order(:period, :category, :id).to_a
      budgets = budgets.select { |budget| budget.category == category } if category
      budgets.map { |budget| {budget: budget, status: budget.status_on(on, month_start: month_start, tree: tree)} }
    end

    private

    def normalize_amount(amount)
      return nil if amount.nil?
      amount.to_s.delete(",")
    end

    def audit_values(budget)
      budget.attributes.slice("period", "category", "project_id", "amount", "alert_percent").transform_values { |value|
        value.is_a?(BigDecimal) ? value.to_s("F") : value
      }
    end

    # Same before/after diffing as Finance::BaseController#audit! (restricted to fields that actually
    # changed), reimplemented here rather than shared, because that helper is an ActionController
    # concern method and this class has no controller context — matching how each existing
    # BillieCommand::Handlers class already writes its own small `audit` helper rather than depend on one.
    def record_audit(action, budget, before:, after:)
      changed = (before.keys | after.keys).reject { |key| before[key] == after[key] }
      Finance::AuditEvent.record!(user: @user, action: action, subject: budget, summary: budget.scope_label || "total",
        changes: {"before" => before.slice(*changed), "after" => after.slice(*changed)})
    end
  end
end

# Integration contract (for the session owning app/services/billie_command/*, not implemented there
# by this session — see the class comment above and AGENTS.md "Working alongside other sessions"):
#
# BillieCommand::Handlers::BudgetSet and BudgetQuery can delegate to Finance::BudgetActions instead of
# touching Finance::Budget directly, which immediately gains them:
#   - project-scoped and everything-scoped budgets (today hardcoded to `project_id: nil`, category-only)
#   - delete (no `budget.delete`/`budget.remove` command exists yet)
#   - alert_percent in the same create/update call (today only amount is settable post-draft)
# Mapping from a structured draft (the output of "NLP -> Answer -> multi-turn guidance -> structured
# draft" in a BudgetSet#prepare-equivalent step) to this class:
#   draft.scope          -> BudgetActions#resolve_scope / #create(scope:) / #update's untouched scope
#   draft.period         -> period:
#   draft.amount         -> amount: (string or numeric; thousands separators are stripped)
#   draft.alert_percent  -> alert_percent: (defaults to Finance::Domain's 90 when omitted on create)
# Result#ok / Result#errors map directly onto the existing Outcome#clarifications (one clarification
# per Finance::Budget validation error) or a Refused for a hard failure, exactly as BudgetSet does
# today for its narrower case. Result#budget is the saved/destroyed record for building the card and
# undo payload the same way BudgetSet#execute already does. #resolve_scope/#create/#update raise
# ActiveRecord::RecordNotFound for a project id outside the user — that should become a `not_found`-
# style refusal, not a clarification (a user can't fix "that project id doesn't exist" by rephrasing).
#
# Budget methods beyond today's single spending-limit shape (envelope/percentage/zero-based/goal/
# revenue-expense, §6.2-6.7) are not exposed here yet: they need the new tables in
# docs/architecture/budget-engine.md §3, blocked on the db/schema.rb claim (see
# docs/progress/BUDGET_ENGINE.md "Blockers"). Finance::BudgetEngine (app/services/finance/budget_engine.rb)
# already has the pure calculations ready for whichever session picks that up once schema is free; this
# class is the place a `budget.allocate`/`budget.set_goal`/etc. action would add its persistence-backed
# methods alongside today's create/update/delete/query.
