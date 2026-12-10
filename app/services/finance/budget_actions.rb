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
    # `code`: a machine-readable refusal (e.g. a Finance::BudgetLifecycle error such as "transition_not_allowed",
    # or "period_kind_unavailable"), nil when ok or when only messages are available.
    Result = Data.define(:ok, :budget, :errors, :code) do
      def initialize(ok:, budget: nil, errors: [], code: nil) = super
    end

    # The §7/§8/§18 settings create/update accept (columns of migration 20261204010000).
    LIFECYCLE_KEYS = %w[period_config starts_on ends_on scope_rules rollover_policy notification_preferences automation].freeze

    def initialize(user)
      @user = user
    end

    # scope: "" (everything budget) | "category:<name>" | "project:<id>" | "tag:<id>" | "account:<id>".
    # The last two (W12, §6.6/§8) are a single-value §8 compound scope (Finance::BudgetScopes), the same
    # mechanism a richer Billie-built scope_rules document uses, so BudgetScopes/status_on need no change.
    # Raises ActiveRecord::RecordNotFound for an id outside this user, same as every other user-scoped
    # `find` in this codebase (never leak another user's record ids as a validation error).
    def resolve_scope(scope)
      scope = scope.to_s
      if scope.start_with?("category:")
        {category: scope.delete_prefix("category:")}
      elsif scope.start_with?("project:")
        {project_id: @user.finance_projects.find(scope.delete_prefix("project:")).id}
      elsif scope.start_with?("tag:")
        {scope_rules: BudgetScopes.normalize({"include" => {"tags" => [@user.finance_tags.find(scope.delete_prefix("tag:")).id]}})}
      elsif scope.start_with?("account:")
        {scope_rules: BudgetScopes.normalize({"include" => {"accounts" => [@user.finance_bank_accounts.find(scope.delete_prefix("account:")).id]}})}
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
    #
    # Periods, scopes and lifecycle (§7, §8, §12, §18), all optional:
    # - period_config: a Finance::BudgetPeriods config ({kind:, month_start_day:, week_start_day:,
    #   fiscal_year_start_month:, anchor_date:, starts_on:, ends_on:}); its kind becomes `period` (so `period`
    #   may be omitted). Kinds the database cannot store yet are refused with code "period_kind_unavailable".
    # - starts_on / ends_on: ISO dates (or Date); they win over dates inside period_config. A future start makes
    #   the budget "scheduled" unless a status is given (a given scheduled/active status is checked with
    #   Finance::BudgetLifecycle.check from draft).
    # - scope_rules: a Finance::BudgetScopes document; it replaces the legacy scope, so `scope` must be blank.
    # - rollover_policy, notification_preferences, automation: Finance::BudgetRollover / BudgetNotifications.
    # Each is validated with the matching .problems; the first problem is returned as `code`.
    def create(amount:, scope: "", period: nil, alert_percent: nil, planning_method: "simple", currency: nil, name: nil, purpose: nil, components: nil,
      status: nil, uuid: nil, period_config: nil, starts_on: nil, ends_on: nil, scope_rules: nil, rollover_policy: nil,
      notification_preferences: nil, automation: nil)
      settings = lifecycle_settings(period_config: period_config, starts_on: starts_on, ends_on: ends_on, scope_rules: scope_rules,
        rollover_policy: rollover_policy, notification_preferences: notification_preferences, automation: automation)
      return settings if settings.is_a?(Result)
      return refusal("scope_conflict") if settings.key?(:scope_rules) && scope.present?
      period = settings.delete(:period) || period
      attrs = resolve_scope(scope).merge(period: period, amount: normalize_amount(amount)).merge(settings)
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
      config = BudgetLifecycle.period_config(budget, month_start)
      if status.present?
        return invalid unless Budget::TRANSITIONS.key?(status.to_s) && %w[draft scheduled active paused].include?(status.to_s)
        # A zero-based plan has no lines yet at creation, so it can only start as a draft.
        return Result.new(ok: false, errors: issue_messages([BudgetMethods.issue("not_balanced")])) if planning_method == "zero_based" && status.to_s != "draft"
        if %w[scheduled active].include?(status.to_s) && (code = BudgetLifecycle.check(from: "draft", to: status.to_s, period: config, today: today))
          return refusal("lifecycle_#{code}", code: code)
        end
        budget.status = status.to_s
      elsif budget.status == "active"
        budget.status = BudgetLifecycle.activation_status(config, today)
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

    # The legacy scope (category/project) is set only at creation, matching the controller: callers that want
    # to change it create a new budget and delete the old one. A compound scope (scope_rules) can be edited.
    # New keywords (see #create) are optional; nil keeps the stored value, "" or {} clears it (dates/settings).
    # Changing `period` alone on a budget with a period_config keeps its other settings under the new kind.
    def update(id, period: nil, amount: nil, alert_percent: nil, period_config: nil, starts_on: nil, ends_on: nil, scope_rules: nil,
      rollover_policy: nil, notification_preferences: nil, automation: nil)
      settings = lifecycle_settings(period_config: period_config, starts_on: starts_on, ends_on: ends_on, scope_rules: scope_rules,
        rollover_policy: rollover_policy, notification_preferences: notification_preferences, automation: automation)
      return settings if settings.is_a?(Result)
      period = settings.delete(:period) || period
      change(id, "update") do |budget|
        if period && !settings.key?(:period_config) && budget.has_attribute?(:period_config) && budget[:period_config].present?
          settings[:period_config] = budget[:period_config].merge("kind" => period.to_s)
        end
        if settings[:scope_rules].present? && (budget.category.present? || budget.project_id.present?)
          refuse_code!(budget, "scope_conflict")
        end
        budget.update!({period: period, amount: normalize_amount(amount), alert_percent: alert_percent}.compact.merge(settings))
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
        stamps = budget.method_inputs.fetch("envelope_rollover_periods", {}).except(label.to_s)
        budget.update!(method_inputs: budget.method_inputs.merge("envelope_rollover_periods" => stamps)) if budget.method_inputs.key?("envelope_rollover_periods")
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

    # Display view (§2.6/§15): purely a rendering preference, never the plan itself, so `change`'s
    # before/after plan snapshot never includes it and switching views writes no revision.
    def set_view(id, view:)
      return invalid unless Domain::BUDGET_VIEWS.include?(view.to_s)
      change(id, "view") { |budget| budget.update!(view_preference: view.to_s) }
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
        refuse!(budget, "not_for_method") unless budget.revenue_expense_method?
        budget.update!(method_inputs: budget.method_inputs.merge("forecast" => values.transform_values { |v| v.to_s("F") }))
      end
    end

    # A named line within a revenue & expense plan (§6.6/§6.7/§8), breaking the planned totals above
    # down further -- "Salary" within expected_revenue, "Rent" within the operating expenses. Stored the
    # same way as category/zero-based lines (finance_budget_allocations), through its own action because
    # #allocate's line_method? gate and zero-based kind default do not apply here. Removed the same way
    # as any other line, through #remove_allocation (unconditional on method).
    def forecast_line(id, label:, amount:, kind:, category: nil)
      planned = planning_amount(amount)
      return invalid unless planned && label.is_a?(String) && label.strip.present? && BudgetMethods::REVENUE_EXPENSE_LINE_KINDS.include?(kind.to_s)

      change(id, "forecast_line") do |budget|
        refuse!(budget, "not_for_method") unless budget.revenue_expense_method?
        allocation = budget.allocations.find_or_initialize_by(label: label.strip)
        if category.present?
          refuse!(budget, "unknown_category", category) unless tree.include?(category.to_s)
          allocation.category = category.to_s
        end
        allocation.kind = kind.to_s
        allocation.position = budget.allocations.maximum(:position).to_i + 1 if allocation.new_record?
        allocation.planned_amount = planned
        allocation.save!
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
    # negative for overspending carried forward, set by hand. The value is carried into the current period only
    # (PWA-049): the label is stamped with that period's start in envelope_rollover_periods and
    # Finance::Budget#envelope_rollover_for ignores it in every other period. Writing drops values that belong
    # to an earlier period and stamps the ones still in effect (including legacy unstamped ones).
    def set_envelope_rollover(id, label:, amount:)
      text = amount.to_s.strip
      negative = text.start_with?("-")
      value = planning_amount(text.delete_prefix("-"))
      return invalid unless value
      value = -value if negative
      change(id, "rollover") do |budget|
        refuse!(budget, "not_for_method") unless envelope_budget?(budget)
        refuse!(budget, "unknown_line", label.to_s) unless budget.allocations.exists?(label: label.to_s)
        starts_on = budget.period_window(today, month_start)[:from]
        rollover = budget.envelope_rollover_for(starts_on, month_start).merge(label.to_s => value.to_s("F"))
        rollover.delete(label.to_s) if value.zero?
        stamps = rollover.keys.index_with { starts_on.iso8601 }
        budget.update!(method_inputs: budget.method_inputs.merge("envelope_rollover" => rollover, "envelope_rollover_periods" => stamps))
      end
    end

    # A one-off adjustment to a single period's planned amount (§7 "period-specific overrides"), without
    # changing the budget's ongoing recurring plan. Only the period currently open (or starting today or
    # later) can be overridden; a closed period is immutable history (Finance::BudgetHistory bakes the
    # override into that period's own finance_budget_periods.overrides row when it closes, then clears
    # it here). `amount` blank clears a pending override.
    def set_period_override(id, starts_on:, amount:)
      date = BudgetPeriods.parse_date(starts_on.is_a?(Date) ? starts_on : starts_on.to_s)
      return invalid unless date
      clearing = amount.to_s.strip.empty?
      value = clearing ? nil : planning_amount(amount)
      return invalid unless clearing || value&.positive?
      change(id, "period_override") do |budget|
        refuse_code!(budget, "period_override_not_for_method") unless BudgetLifecycle.tracks_transactions?(budget.status) && BudgetPeriods.recurring?(BudgetLifecycle.period_config(budget, month_start)[:kind])
        window = BudgetPeriods.window(date, BudgetLifecycle.period_config(budget, month_start))
        current = window && window[:from] == date && (window[:to].nil? || window[:to] >= today)
        refuse_code!(budget, "period_override_not_current") unless current
        overrides = budget.method_inputs.fetch("period_overrides", {})
        overrides = clearing ? overrides.except(date.iso8601) : overrides.merge(date.iso8601 => {"amount" => value.to_s("F")})
        budget.update!(method_inputs: budget.method_inputs.merge("period_overrides" => overrides))
      end
    end

    # Every move is checked by Finance::BudgetLifecycle.check (§12): the shared transition table plus the date
    # guards (a scheduled budget needs a future start, activation needs a reached start and an unfinished
    # period, un-archiving needs an ended period or a reached goal) on the person's own today. A refusal carries
    # the lifecycle error code in Result#code and changes nothing.
    def transition_status(id, status:, reason: nil)
      status = status.to_s
      code = nil
      result = change(id, "transition", reason: reason) do |budget|
        code = BudgetLifecycle.check(from: budget.status, to: status, period: BudgetLifecycle.period_config(budget, month_start), today: today,
          goal_reached: status == "completed" && budget.goal_reached?(today))
        refuse_code!(budget, "lifecycle_#{code}") if code
        if %w[scheduled active].include?(status)
          issues = budget.activation_issues(tree: tree)
          issue_messages(issues).each { |message| budget.errors.add(:base, message) }
          raise ActiveRecord::RecordInvalid, budget if issues.any?
        end
        budget.update!(status: status)
      end
      code ? result.with(code: code) : result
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
    # never raise alerts or count totals for drafts, scheduled, paused, completed or archived budgets;
    # `active_only: true` leaves them out entirely. `tracking` says whether actuals are still matched
    # (active, paused and completed budgets keep tracking; a paused one is tracked but not monitored).
    # `on` defaults to the person's own today (their time zone), not the server's.
    def query(on: nil, category: nil, active_only: false)
      on ||= today
      budgets = @user.finance_budgets.includes(:project).order(:period, :category, :id).to_a
      budgets = budgets.select { |budget| budget.category == category } if category
      budgets = budgets.select { |budget| BudgetLifecycle.counts_in_active_totals?(budget.status) } if active_only
      budgets.map do |budget|
        {budget: budget, status: budget.status_on(on, month_start: month_start, tree: tree), lifecycle: budget.status,
         monitored: BudgetLifecycle.alerts_enabled?(budget.status), tracking: BudgetLifecycle.tracks_transactions?(budget.status)}
      end
    end

    private

    def invalid
      Result.new(ok: false, errors: [I18n.t("budget_planning.invalid")])
    end

    def tree = @tree ||= Finance::CategoryTree.new(@user)

    def today = @user.finance_today

    # A refusal before anything is written: message key budget_planning.issues.<message_code>.
    def refusal(message_code, code: message_code)
      Result.new(ok: false, errors: [lifecycle_message(message_code)], code: code)
    end

    def lifecycle_message(code)
      I18n.t("budget_planning.issues.#{code}", default: I18n.t("budget_planning.invalid"))
    end

    def refuse_code!(budget, message_code)
      budget.errors.add(:base, lifecycle_message(message_code))
      raise ActiveRecord::RecordInvalid, budget
    end

    def plain_hash(value)
      return value.to_unsafe_h.to_h if value.respond_to?(:to_unsafe_h)
      value.is_a?(Hash) ? value : nil
    end

    # Validated attributes for the §7/§8/§18 settings that were passed (nil = not passed), or a refusal Result.
    # Problems use the same codes as the TypeScript twins, prefixed by area (period_, scope_, rollover_,
    # notification_). Dates live in the starts_on/ends_on columns; period_config keeps the kind and its settings.
    # Requirements that depend on stored values (a one-off kind's start date on update) are left to the model.
    def lifecycle_settings(period_config:, starts_on:, ends_on:, scope_rules:, rollover_policy:, notification_preferences:, automation:)
      out = {}
      {starts_on: starts_on, ends_on: ends_on}.each do |key, value|
        next if value.nil?
        if value == ""
          out[key] = nil
        else
          date = BudgetPeriods.parse_date(value.is_a?(Date) ? value : value.to_s)
          return refusal("period_date_invalid") unless date
          out[key] = date
        end
      end
      unless period_config.nil?
        raw = plain_hash(period_config)
        return refusal("period_kind_invalid") unless raw
        if raw.empty?
          out[:period_config] = {}
        else
          config = BudgetPeriods.config(raw)
          %i[starts_on ends_on].each { |key| out[key] = config[key] if !out.key?(key) && config.key?(key) }
          dated = config.merge(out.slice(:starts_on, :ends_on).compact)
          problems = BudgetPeriods.problems(dated)
          return refusal("period_#{problems.first}") if problems.any?
          return refusal("period_kind_unavailable") unless Budget.storable_periods.include?(config[:kind])
          out[:period_config] = BudgetPeriods.dump(config.except(:starts_on, :ends_on))
          out[:period] = config[:kind]
        end
      end
      if out[:starts_on].is_a?(Date) && out[:ends_on].is_a?(Date) && out[:ends_on] < out[:starts_on]
        return refusal("period_ends_before_starts")
      end
      unless scope_rules.nil?
        raw = plain_hash(scope_rules)
        return refusal("scope_filter_value_invalid") unless raw
        problems = raw.empty? ? [] : BudgetScopes.problems(raw)
        return refusal("scope_#{problems.first}") if problems.any?
        out[:scope_rules] = raw.empty? ? {} : BudgetScopes.normalize(raw)
      end
      unless rollover_policy.nil?
        raw = plain_hash(rollover_policy)
        problems = raw ? BudgetRollover.problems(raw) : ["mode_invalid"]
        return refusal("rollover_#{problems.first}") if problems.any?
        out[:rollover_policy] = raw.deep_stringify_keys
      end
      unless notification_preferences.nil?
        raw = plain_hash(notification_preferences)
        problems = raw ? BudgetNotifications.problems(raw) : ["kind_invalid"]
        return refusal("notification_#{problems.first}") if problems.any?
        out[:notification_preferences] = raw.deep_stringify_keys
      end
      unless automation.nil?
        raw = plain_hash(automation)&.to_h&.transform_keys { |key| key.to_s.underscore }
        valid = raw && (raw.keys - BudgetNotifications::AUTOMATION_DEFAULTS.keys).empty? && raw.values.all? { |value| value == true || value == false }
        return refusal("automation_invalid") unless valid
        out[:automation] = raw
      end
      out
    end

    def month_start = @month_start ||= Finance::Book.default_for(@user).month_start_day

    def line_method?(budget) = budget.line_method?

    def percentage_budget?(budget) = budget.percentage_method?

    def envelope_budget?(budget) = budget.envelope_method?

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
      audit_values(budget).merge(lifecycle_snapshot(budget)).merge("status" => budget.status, "method" => budget[:method], "method_inputs" => budget.method_inputs.deep_dup,
        "allocations" => budget.allocations.reorder(:id).pluck(:label, :planned_amount).to_h.transform_values { |v| v.to_s("F") },
        "goal" => budget.reload_goal&.attributes&.slice("target_amount", "target_date", "frequency")&.as_json)
    end

    # The §7/§8/§18 settings in revisions (§12 original plan vs adjustments); empty values are left out so the
    # snapshots of budgets that never use them are unchanged.
    def lifecycle_snapshot(budget)
      LIFECYCLE_KEYS.select { |key| budget.has_attribute?(key) }.to_h { |key| [key, budget[key].is_a?(Date) ? budget[key].iso8601 : budget[key].as_json] }.compact_blank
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
