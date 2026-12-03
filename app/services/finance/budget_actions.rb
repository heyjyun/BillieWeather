module Finance
  # Budget actions shared by the Web and Billie Command. Plan writes lock the owning budget,
  # so each allocation, goal or lifecycle revision describes one committed change.
  #
  # Every plan write is validated by the budget's own method (Finance::Budget#plan_issues, built on
  # Finance::BudgetMethods): a write that would make the plan contradictory for its method — a category
  # line overlapping its parent, envelopes assigned beyond their funding, shares above 100%, a zero-based
  # plan over-allocated, an incompatible hybrid — is refused and nothing is saved. Moving to scheduled or
  # active additionally requires a complete plan (Budget#activation_issues: e.g. a balanced zero-based
  # plan). Public signatures stay backward compatible; new arguments are optional keywords.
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
    # Method, period and scope are independent: any method works with any period and scope. A
    # zero-based budget starts as a draft, because it can only be activated once every unit of its
    # funding is assigned. `currency` is the budget's planning currency (§17); `components` the
    # combined methods of a hybrid budget (§6.8).
    # `status` (default active; zero-based defaults to draft) and `uuid` let callers such as
    # Finance::BudgetDrafts save a draft with a stable identity in the same write.
    def create(scope:, period:, amount:, alert_percent: nil, planning_method: "simple", currency: nil, name: nil, purpose: nil, components: nil,
      status: nil, uuid: nil)
      attrs = resolve_scope(scope).merge(period: period, amount: normalize_amount(amount))
      attrs[:alert_percent] = alert_percent if alert_percent
      attrs[:currency] = currency.to_s.upcase if currency.present?
      attrs[:name] = name.to_s.strip.first(100) if name.present?
      attrs[:purpose] = purpose.to_s.strip.first(100) if purpose.present?
      budget = @user.finance_budgets.new(attrs)
      unless Domain::BUDGET_METHODS.include?(planning_method)
        return Result.new(ok: false, errors: [I18n.t("budget_planning.invalid")])
      end
      budget[:method] = planning_method
      budget.status = "draft" if planning_method == "zero_based"
      if status.present?
        return invalid unless Budget::TRANSITIONS.key?(status.to_s) && %w[draft scheduled active paused].include?(status.to_s)
        # A zero-based plan has no lines yet at creation, so it can only start as a draft.
        return Result.new(ok: false, errors: issue_messages([BudgetMethods.issue("not_balanced")])) if planning_method == "zero_based" && status.to_s != "draft"
        budget.status = status.to_s
      end
      budget.uuid = uuid if uuid.present?
      if planning_method == "hybrid" && components
        issues = BudgetMethods.validate_hybrid_components(Array(components).map(&:to_s))
        return Result.new(ok: false, errors: issue_messages(issues)) if BudgetMethods.errors?(issues)
        budget.method_inputs = {"components" => Array(components).map(&:to_s)}
      end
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

    # A category line, an envelope or a zero-based line, depending on the method. `category` links the
    # line to a category subtree (required for category budgets; defaults to the label when the label
    # is a category); `kind` is spending/savings/debt/reserve for zero-based lines. Percentage, goal and
    # revenue & expense budgets have no free allocation lines (their amounts are derived).
    def allocate(id, label:, amount:, category: nil, kind: nil)
      planned = planning_amount(amount)
      return invalid unless planned && label.is_a?(String) && label.strip.present?

      change(id, "allocate") do |budget|
        refuse!(budget, "not_for_method") unless line_method?(budget)
        allocation = budget.allocations.find_or_initialize_by(label: label.strip)
        if category.present?
          refuse!(budget, "unknown_category", category) unless tree.include?(category.to_s)
          allocation.category = category.to_s
        elsif allocation.new_record? && (budget.planning_method == "category" || Array(budget.method_inputs["components"]).include?("category")) && tree.include?(label.strip)
          allocation.category = label.strip
        end
        allocation.kind = kind.to_s if kind.present?
        allocation.kind ||= "spending" if budget.planning_method == "zero_based"
        allocation.position = budget.allocations.maximum(:position).to_i + 1 if allocation.new_record?
        allocation.planned_amount = planned
        allocation.save!
      end
    end

    # Switch a budget to another method, keeping its lines and inputs. The plan must be valid for the new
    # method; a budget that is already scheduled/active must also be complete for it (§6, §12).
    def change_method(id, method:)
      return invalid unless Domain::BUDGET_METHODS.include?(method.to_s)
      change(id, "method") do |budget|
        budget.update!(method: method.to_s)
        budget.allocations.where(kind: nil).update_all(kind: "spending") if method.to_s == "zero_based"
        if %w[scheduled active].include?(budget.status) && (issues = budget.activation_issues(tree: tree)).any?
          issue_messages(issues).each { |message| budget.errors.add(:base, message) }
          raise ActiveRecord::RecordInvalid, budget
        end
      end
    end

    def remove_allocation(id, label:)
      change(id, "allocate") do |budget|
        budget.allocations.find_by(label: label.to_s)&.destroy || refuse!(budget, "unknown_line", label.to_s)
        shares = budget.method_inputs.fetch("envelope_rollover", {}).except(label.to_s)
        budget.update!(method_inputs: budget.method_inputs.merge("envelope_rollover" => shares)) if budget.method_inputs.key?("envelope_rollover")
      end
    end

    def transfer(id, from_label:, to_label:, amount:)
      value = planning_amount(amount)
      return invalid unless value&.positive? && from_label.is_a?(String) && to_label.is_a?(String) && from_label != to_label

      change(id, "transfer") do |budget|
        refuse!(budget, "not_for_method") unless line_method?(budget)
        rows = budget.allocations.where(label: [from_label, to_label]).index_by(&:label)
        unless rows.size == 2 && rows.fetch(from_label).planned_amount >= value
          budget.errors.add(:base, I18n.t("budget_planning.invalid_transfer"))
          raise ActiveRecord::RecordInvalid, budget
        end
        if envelope_budget?(budget)
          # Envelope reallocation (§6.2): only unspent money can move, and no transaction is created.
          status = budget.method_status(@user.finance_today, month_start: month_start, tree: tree)
          envelopes = (status[:envelope] || status)[:envelopes] || []
          moved = BudgetMethods.move_envelope_funds(envelopes, from_label: from_label, to_label: to_label, amount: value)
          refuse!(budget, moved[:code], from_label) unless moved[:ok]
        end
        lines = rows.values.map { |row| {label: row.label, allocated: row.planned_amount} }
        BudgetEngine.reallocate_envelopes(lines, from_label: from_label, to_label: to_label, amount: value).each do |line|
          rows.fetch(line[:label]).update!(planned_amount: line[:allocated])
        end
      end
    end

    # `planned_contribution`: the amount the person plans to put in each period (drives the estimated
    # completion date and the on-track check). Omit it to keep the current plan; "" clears it.
    def set_goal(id, target_amount:, target_date: nil, frequency: nil, planned_contribution: :keep)
      value = planning_amount(target_amount)
      return invalid unless value&.positive?
      date = Date.iso8601(target_date.to_s) if target_date.present?
      planned = planning_amount(planned_contribution) if planned_contribution != :keep && planned_contribution.present?
      return invalid if planned_contribution != :keep && planned_contribution.present? && !planned&.positive?

      change(id, "goal") do |budget|
        (budget.goal || budget.build_goal).update!(target_amount: value, target_date: date, frequency: frequency.presence)
        unless planned_contribution == :keep
          inputs = planned ? budget.method_inputs.merge("planned_contribution" => planned.to_s("F")) : budget.method_inputs.except("planned_contribution")
          budget.update!(method_inputs: inputs)
        end
      end
    rescue Date::Error
      invalid
    end

    # A share of the funding base (§6.3). `group` is needs/wants/savings/debt/custom; `category` links the
    # share to the spending it is compared with (actual spending share). A zero percent removes the share.
    def percentage(id, label:, percent:, group: nil, category: nil)
      value = planning_amount(percent)
      return invalid unless value && value <= 100 && label.is_a?(String) && label.strip.length.between?(1, 100)
      return invalid if group.present? && !BudgetMethods::PERCENTAGE_GROUPS.include?(group.to_s)

      change(id, "percentage") do |budget|
        refuse!(budget, "not_for_method") unless percentage_budget?(budget)
        splits = budget.method_inputs.fetch("percentages", {}).dup
        meta = budget.method_inputs.fetch("percentage_meta", {}).dup
        if value.zero?
          splits.delete(label.strip)
          meta.delete(label.strip)
        else
          splits[label.strip] = value.to_s("F")
          refuse!(budget, "unknown_category", category) if category.present? && !tree.include?(category.to_s)
          position = meta.dig(label.strip, "position") || (meta.values.filter_map { |entry| entry["position"] }.max || -1) + 1
          meta[label.strip] = (meta[label.strip] || {}).merge({"group" => group.presence, "category" => category.presence, "position" => position}.compact)
        end
        budget.method_inputs = budget.method_inputs.merge("percentages" => splits, "percentage_meta" => meta)
        unless budget.percentage_plan[:valid]
          budget.errors.add(:base, I18n.t("budget_planning.over_percent"))
          raise ActiveRecord::RecordInvalid, budget
        end
        budget.save!
      end
    end

    # Replaces the shares with a preset (the 50/30/20 method); `labels` may localize the three line names.
    def apply_percentage_preset(id, preset: "50_30_20", labels: {})
      return invalid unless preset.to_s == "50_30_20"
      change(id, "percentage") do |budget|
        refuse!(budget, "not_for_method") unless percentage_budget?(budget)
        names = labels.to_h.transform_keys(&:to_s)
        lines = BudgetMethods::FIFTY_THIRTY_TWENTY.map { |line| line.merge(label: names[line[:group]].presence&.strip&.first(100) || line[:label]) }
        budget.update!(method_inputs: budget.method_inputs.merge(
          "percentages" => lines.to_h { |line| [line[:label], (BigDecimal(line[:basis_points]) / 100).to_s("F")] },
          "percentage_meta" => lines.each_with_index.to_h { |line, index| [line[:label], {"group" => line[:group], "position" => index}] }
        ))
      end
    end

    # The explicitly selected funding base of a percentage plan: the budget amount or the period's income.
    def set_funding_basis(id, basis:)
      return invalid unless %w[amount income].include?(basis.to_s)
      change(id, "percentage") do |budget|
        refuse!(budget, "not_for_method") unless percentage_budget?(budget)
        budget.update!(method_inputs: budget.method_inputs.merge("funding_basis" => basis.to_s))
      end
    end

    def forecast(id, inputs:)
      values = Budget::FORECAST_FIELDS.to_h { |key| [key, planning_amount(inputs[key].presence || "0")] }
      return invalid unless values.values.all?
      change(id, "forecast") do |budget|
        refuse!(budget, "not_for_method") unless %w[revenue_expense hybrid].include?(budget.planning_method) &&
          (budget.planning_method != "hybrid" || budget.method_inputs["components"].blank? || budget.components.include?("revenue_expense"))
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

    # A dated contribution to the goal (§6.5): counted as progress from its date on; a future date is a
    # scheduled contribution, shown but not yet counted.
    def record_contribution(id, amount:, on: nil)
      value = planning_amount(amount)
      return invalid unless value&.positive?
      day = on.present? ? Date.iso8601(on.to_s) : @user.finance_today
      change(id, "contributed") do |budget|
        refuse!(budget, "missing_goal") unless budget.goal
        log = Array(budget.method_inputs["contributions"]) + [{"on" => day.iso8601, "amount" => value.to_s("F")}]
        budget.update!(method_inputs: budget.method_inputs.merge("contributions" => log.sort_by { |entry| entry["on"] }))
      end
    rescue Date::Error
      invalid
    end

    # The methods a hybrid budget combines (§6.8), checked against the compatibility rules.
    def set_components(id, components:)
      parts = Array(components).map(&:to_s)
      issues = BudgetMethods.validate_hybrid_components(parts)
      return Result.new(ok: false, errors: issue_messages(issues)) if BudgetMethods.errors?(issues)
      change(id, "components") do |budget|
        refuse!(budget, "not_for_method") unless budget.planning_method == "hybrid"
        budget.update!(method_inputs: budget.method_inputs.merge("components" => parts))
      end
    end

    # A spending cap inside a hybrid budget (e.g. a daily limit on a travel budget): window is
    # day, week or period.
    def set_limit(id, amount:, window:)
      value = planning_amount(amount)
      return invalid unless value&.positive? && BudgetMethods::LIMIT_WINDOWS.include?(window.to_s)
      change(id, "limit") do |budget|
        refuse!(budget, "not_for_method") unless budget.planning_method == "hybrid" && budget.components.include?("simple")
        budget.update!(method_inputs: budget.method_inputs.merge("limit" => {"amount" => value.to_s("F"), "window" => window.to_s}))
      end
    end

    # Rollover carried into an envelope from the previous period (§6.2/§7): positive for unused money,
    # negative for overspending carried forward. Written by period close (Finance::BudgetRollover) or by hand.
    def set_envelope_rollover(id, label:, amount:)
      text = amount.to_s.strip
      negative = text.start_with?("-")
      value = planning_amount(text.delete_prefix("-"))
      return invalid unless value
      value = -value if negative
      change(id, "rollover") do |budget|
        refuse!(budget, "not_for_method") unless envelope_budget?(budget)
        refuse!(budget, "unknown_line", label.to_s) unless budget.allocations.exists?(label: label.to_s)
        rollover = budget.method_inputs.fetch("envelope_rollover", {}).merge(label.to_s => value.to_s("F"))
        rollover.delete(label.to_s) if value.zero?
        budget.update!(method_inputs: budget.method_inputs.merge("envelope_rollover" => rollover))
      end
    end

    def transition_status(id, status:, reason: nil)
      change(id, "transition", reason: reason) do |budget|
        unless Budget::TRANSITIONS.fetch(budget.status).include?(status)
          budget.errors.add(:base, I18n.t("budget_planning.invalid"))
          raise ActiveRecord::RecordInvalid, budget
        end
        if %w[scheduled active].include?(status)
          issues = budget.activation_issues(tree: tree)
          issue_messages(issues).each { |message| budget.errors.add(:base, message) }
          raise ActiveRecord::RecordInvalid, budget if issues.any?
        end
        budget.update!(status: status)
      end
    end

    # The method-specific dashboard for one budget (§14/§16), as of `on`.
    def dashboard(id, on: @user.finance_today)
      @user.finance_budgets.find(id).method_status(on, month_start: month_start, tree: tree)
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
    # Only active budgets are monitored (§12): every row carries `lifecycle` and `monitored`, so callers
    # never raise alerts for drafts, scheduled, paused, completed or archived budgets; `active_only: true`
    # leaves them out entirely.
    def query(on: Date.current, category: nil, active_only: false)
      budgets = @user.finance_budgets.includes(:project).order(:period, :category, :id).to_a
      budgets = budgets.select { |budget| budget.category == category } if category
      budgets = budgets.select { |budget| budget.status == "active" } if active_only
      budgets.map do |budget|
        {budget: budget, status: budget.status_on(on, month_start: month_start, tree: tree), lifecycle: budget.status, monitored: budget.status == "active"}
      end
    end

    private

    def invalid
      Result.new(ok: false, errors: [I18n.t("budget_planning.invalid")])
    end

    def tree = @tree ||= Finance::CategoryTree.new(@user)

    def month_start = @month_start ||= Finance::Book.default_for(@user).month_start_day

    def line_method?(budget)
      return Budget::LINE_METHODS.include?(budget.planning_method) unless budget.planning_method == "hybrid"
      parts = budget.method_inputs["components"]
      return true if parts.blank? # legacy hybrid
      (parts & %w[category envelope]).any? && !(parts.include?("envelope") && parts.include?("percentage"))
    end

    def percentage_budget?(budget)
      budget.planning_method == "percentage" ||
        (budget.planning_method == "hybrid" && (budget.method_inputs["components"].blank? || budget.components.include?("percentage")))
    end

    def envelope_budget?(budget)
      budget.planning_method == "envelope" || (budget.planning_method == "hybrid" && Array(budget.method_inputs["components"]).include?("envelope"))
    end

    def refuse!(budget, code, label = nil)
      budget.errors.add(:base, issue_messages([BudgetMethods.issue(code, label)]).first)
      raise ActiveRecord::RecordInvalid, budget
    end

    def issue_messages(issues)
      issues.map do |entry|
        message = I18n.t("budget_planning.issues.#{entry[:code]}", default: I18n.t("budget_planning.invalid"))
        entry[:label].present? ? "#{message} (#{entry[:label]})" : message
      end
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
        issues_before = budget.plan_issues(tree: tree)
        yield budget
        budget.allocations.reset
        budget.reload_goal
        if budget[:method] == "zero_based" && budget.allocations.sum(:planned_amount) > budget.amount
          budget.errors.add(:base, I18n.t("budget_planning.over_limit"))
          raise ActiveRecord::RecordInvalid, budget
        end
        # Refuse any write that makes the plan contradictory for its method. Problems a legacy plan
        # already had are not new and do not block unrelated edits (e.g. a lifecycle change).
        introduced = budget.plan_issues(tree: tree) - issues_before
        if introduced.any?
          issue_messages(introduced).each { |message| budget.errors.add(:base, message) }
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
