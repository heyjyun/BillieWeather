module Finance
  # Budget actions shared by the Web and Billie Command. Plan writes lock the owning budget,
  # so each allocation, goal or lifecycle revision describes one committed change.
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
    def create(scope:, period:, amount:, alert_percent: nil, planning_method: "simple")
      attrs = resolve_scope(scope).merge(period: period, amount: normalize_amount(amount))
      attrs[:alert_percent] = alert_percent if alert_percent
      budget = @user.finance_budgets.new(attrs)
      unless Domain::BUDGET_METHODS.include?(planning_method)
        return Result.new(ok: false, errors: [I18n.t("budget_planning.invalid")])
      end
      budget[:method] = planning_method
      Budget.transaction do
        budget.save!
        record_audit("create", budget, before: {}, after: audit_values(budget))
      end
      Result.new(ok: true, budget: budget)
    rescue ActiveRecord::RecordInvalid => error
      Result.new(ok: false, budget: budget, errors: error.record.errors.full_messages)
    rescue ActiveRecord::RecordNotUnique
      Result.new(ok: false, errors: [I18n.t("budget_planning.duplicate")])
    end

    # The scope (category/project) is set only at creation, matching the controller: callers that want
    # to change scope create a new budget and delete the old one, not update one in place.
    def update(id, period: nil, amount: nil, alert_percent: nil)
      change(id, "update") do |budget|
        budget.update!({period: period, amount: normalize_amount(amount), alert_percent: alert_percent}.compact)
      end
    rescue ActiveRecord::RecordNotUnique
      Result.new(ok: false, errors: [I18n.t("budget_planning.duplicate")])
    end

    def allocate(id, label:, amount:)
      planned = planning_amount(amount)
      return invalid unless planned && label.is_a?(String) && label.strip.present?

      change(id, "allocate") do |budget|
        allocation = budget.allocations.find_or_initialize_by(label: label.strip)
        allocation.update!(planned_amount: planned)
      end
    end

    def transfer(id, from_label:, to_label:, amount:)
      value = planning_amount(amount)
      return invalid unless value&.positive? && from_label.is_a?(String) && to_label.is_a?(String) && from_label != to_label

      change(id, "transfer") do |budget|
        rows = budget.allocations.where(label: [from_label, to_label]).index_by(&:label)
        unless rows.size == 2 && rows.fetch(from_label).planned_amount >= value
          budget.errors.add(:base, I18n.t("budget_planning.invalid_transfer"))
          raise ActiveRecord::RecordInvalid, budget
        end
        lines = rows.values.map { |row| {label: row.label, allocated: row.planned_amount} }
        BudgetEngine.reallocate_envelopes(lines, from_label: from_label, to_label: to_label, amount: value).each do |line|
          rows.fetch(line[:label]).update!(planned_amount: line[:allocated])
        end
      end
    end

    def set_goal(id, target_amount:, target_date: nil, frequency: nil)
      value = planning_amount(target_amount)
      return invalid unless value&.positive?
      date = Date.iso8601(target_date.to_s) if target_date.present?

      change(id, "goal") do |budget|
        (budget.goal || budget.build_goal).update!(target_amount: value, target_date: date, frequency: frequency.presence)
      end
    rescue Date::Error
      invalid
    end

    def percentage(id, label:, percent:)
      value = planning_amount(percent)
      return invalid unless value && value <= 100 && label.is_a?(String) && label.strip.length.between?(1, 100)

      change(id, "percentage") do |budget|
        splits = budget.method_inputs.fetch("percentages", {}).dup
        if value.zero?
          splits.delete(label.strip)
        else
          splits[label.strip] = value.to_s("F")
        end
        budget.method_inputs = budget.method_inputs.merge("percentages" => splits)
        unless budget.percentage_plan[:valid]
          budget.errors.add(:base, I18n.t("budget_planning.over_percent"))
          raise ActiveRecord::RecordInvalid, budget
        end
        budget.save!
      end
    end

    def forecast(id, inputs:)
      values = Budget::FORECAST_FIELDS.to_h { |key| [key, planning_amount(inputs[key].presence || "0")] }
      return invalid unless values.values.all?
      change(id, "forecast") do |budget|
        budget.update!(method_inputs: budget.method_inputs.merge("forecast" => values.transform_values { |v| v.to_s("F") }))
      end
    end

    def goal_contribution(id, amount:)
      value = planning_amount(amount)
      return invalid unless value
      change(id, "contributed") do |budget|
        unless budget.goal
          budget.errors.add(:base, I18n.t("budget_planning.invalid"))
          raise ActiveRecord::RecordInvalid, budget
        end
        budget.update!(method_inputs: budget.method_inputs.merge("contributed" => value.to_s("F")))
      end
    end

    def transition_status(id, status:, reason: nil)
      change(id, "transition", reason: reason) do |budget|
        unless Budget::TRANSITIONS.fetch(budget.status).include?(status)
          budget.errors.add(:base, I18n.t("budget_planning.invalid"))
          raise ActiveRecord::RecordInvalid, budget
        end
        budget.update!(status: status)
      end
    end

    # Undo only the latest affected plan revision. Source and destination allocations are restored
    # together, retaining their existing metadata. The undo is itself an audited plan revision.
    def undo_command(id, revision_id)
      change(id, "undo") do |budget|
        revision = budget.revisions.first
        unless revision&.id == revision_id && %w[allocate transfer goal].include?(revision.snapshot["operation"])
          budget.errors.add(:base, I18n.t("budget_planning.invalid"))
          raise ActiveRecord::RecordInvalid, budget
        end
        before = revision.snapshot.fetch("before")
        after = revision.snapshot.fetch("after")
        if revision.snapshot["operation"] == "goal"
          if before["goal"]
            (budget.goal || budget.build_goal).update!(before.fetch("goal"))
          else
            budget.goal&.destroy!
          end
        else
          amounts = before.fetch("allocations")
          after.fetch("allocations").each do |label, value|
            next if amounts[label] == value
            row = budget.allocations.find_by!(label: label)
            amounts.key?(label) ? row.update!(planned_amount: amounts[label]) : row.destroy!
          end
        end
      end
    end

    def delete(id)
      budget = @user.finance_budgets.find(id)
      budget.with_lock do
        before = plan_snapshot(budget)
        budget.destroy!
        record_audit("delete", budget, before: before, after: {})
      end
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

    def invalid
      Result.new(ok: false, errors: [I18n.t("budget_planning.invalid")])
    end

    def planning_amount(input)
      text = input.to_s
      return unless /\A(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?\z/.match?(text)
      value = BigDecimal(normalize_amount(text))
      value if value < 10**13
    end

    def change(id, operation, reason: nil)
      budget = @user.finance_budgets.find(id)
      budget.with_lock do
        before = plan_snapshot(budget)
        yield budget
        if budget[:method] == "zero_based" && budget.allocations.sum(:planned_amount) > budget.amount
          budget.errors.add(:base, I18n.t("budget_planning.over_limit"))
          raise ActiveRecord::RecordInvalid, budget
        end
        after = plan_snapshot(budget)
        if after != before
          # Existing Billie Command previews and undo tokens fingerprint the parent record.
          budget.touch
          budget.revisions.create!(changed_by: @user, snapshot: {operation: operation, before: before, after: after}, reason: reason.presence)
          record_audit("update", budget, before: before, after: after)
        end
      end
      Result.new(ok: true, budget: budget)
    rescue ActiveRecord::RecordInvalid => error
      Result.new(ok: false, budget: budget, errors: error.record.errors.full_messages)
    end

    def plan_snapshot(budget)
      audit_values(budget).merge("status" => budget.status, "method" => budget[:method], "method_inputs" => budget.method_inputs.deep_dup,
        "allocations" => budget.allocations.reorder(:id).pluck(:label, :planned_amount).to_h.transform_values { |v| v.to_s("F") },
        "goal" => budget.reload_goal&.attributes&.slice("target_amount", "target_date", "frequency")&.as_json)
    end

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
