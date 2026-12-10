module Finance
  # A budget (预算): purpose, method, period, scope and presentation are independent attributes. The
  # method decides how the money is planned and monitored (spec §6); Finance::BudgetMethods does the
  # arithmetic. Method data lives in existing columns: allocation lines in finance_budget_allocations
  # (category, envelope, zero-based, hybrid), the goal in finance_budget_goals, and the rest in the
  # method_inputs JSON (migration 20261203155000):
  #
  #   "percentages"        {label => percent}           6.3 shares (legacy shape, kept)
  #   "percentage_meta"    {label => {group, category, position}} 6.3 groups / actual-spending match / order
  #   "funding_basis"      "amount" | "income"          6.3 the explicitly selected funding base
  #   "envelope_rollover"  {label => amount}            6.2 carried in from the previous period
  #   "envelope_rollover_periods" {label => YYYY-MM-DD} 6.2 start of the period each rollover was carried
  #                                                   into; it counts in that period only (PWA-049)
  #   "contributed"        amount                       6.5 saved before tracking (baseline)
  #   "contributions"      [{on, amount}]               6.5 dated contribution schedule/log
  #   "planned_contribution" amount                     6.5 per-period plan, drives the completion date
  #   "forecast"           {field => amount}            6.7 planned revenue and expense lines
  #   "components"         [method, ...]                6.8 hybrid components
  #   "limit"              {amount, window}             6.8 a simple-limit component (daily/weekly cap)
  class Budget < ActiveRecord::Base
    self.table_name = "finance_budgets"

    belongs_to :user
    belongs_to :project, class_name: "Finance::Project", optional: true

    has_many :allocations, -> { order(:position, :id) }, class_name: "Finance::BudgetAllocation", inverse_of: :budget
    has_one :goal, class_name: "Finance::BudgetGoal", inverse_of: :budget
    has_many :revisions, -> { order(id: :desc) }, class_name: "Finance::BudgetRevision", inverse_of: :budget

    # The shared lifecycle table (packages/finance-core/schema/financial-schema.json, Budget spec §12); the guards
    # (dates, goal reached) are Finance::BudgetLifecycle.check, which BudgetActions#transition_status applies.
    TRANSITIONS = Domain::BUDGET_TRANSITIONS

    # Period kinds the live finance_budgets_period check constraint accepts (read once per process). Until the
    # reviewed relaxation (docs/handoff/budget-engine/migrations/20261204010100_*) lands this is month/year, and
    # every other Budget spec §7 kind is refused with the period_kind_unavailable validation error instead of a
    # database error; once the constraint is widened the new kinds are accepted without a code change.
    def self.storable_periods
      @storable_periods ||= begin
        definition = connection.select_value(<<~SQL.squish)
          SELECT pg_get_constraintdef(oid) FROM pg_constraint
          WHERE conname = 'finance_budgets_period' AND conrelid = 'finance_budgets'::regclass
        SQL
        (Domain::BUDGET_PERIODS | (definition.to_s.scan(/'([a-z_]+)'/).flatten & Domain::BUDGET_PERIOD_KINDS)).freeze
      rescue ActiveRecord::ActiveRecordError
        Domain::BUDGET_PERIODS
      end
    end

    def self.reset_storable_periods! = @storable_periods = nil

    validate :period_supported
    validate :lifecycle_settings_valid
    validates :amount, numericality: {greater_than: 0, less_than: 10**13}
    validates :alert_percent, numericality: {only_integer: true, in: 1..100}
    validates :view_preference, inclusion: {in: Domain::BUDGET_VIEWS}, allow_nil: true
    validate :one_scope
    validate :same_owner
    validate :known_currency

    FORECAST_FIELDS = BudgetMethods::REVENUE_EXPENSE_FIELDS
    LINE_METHODS = %w[simple category envelope zero_based hybrid].freeze

    def planning_method = self[:method]

    # The budget's own planning currency (§17), else the person's reporting currency.
    def planning_currency
      currency.presence || user&.finance_profile&.currency || "USD"
    end

    # Smallest amount step in cents for the planning currency (100 for a zero-decimal currency).
    def unit_amount
      exponent = [2, Fx::Registry::UNITS[planning_currency] || 2].min
      BigDecimal(10**(2 - exponent)) / 100
    end

    def components
      return [] unless planning_method == "hybrid"
      Array(method_inputs["components"]).presence || inferred_components
    end

    # Whether the plan is built from labeled allocation lines (category/envelope/zero-based, or a hybrid
    # combining one of those with a compatible component) -- the only methods where the Allocations form
    # (spec §6.1/6.2/6.4) applies. Mirrors Finance::BudgetActions#line_method? (kept in sync; that method
    # delegates here).
    def line_method?
      return LINE_METHODS.include?(planning_method) unless planning_method == "hybrid"
      parts = method_inputs["components"]
      return true if parts.blank? # legacy hybrid: nothing recorded yet, so nothing to exclude
      (parts & %w[category envelope]).any? && !(parts.include?("envelope") && parts.include?("percentage"))
    end

    def envelope_method? = planning_method == "envelope" || (planning_method == "hybrid" && components.include?("envelope"))

    def percentage_method? = planning_method == "percentage" || (planning_method == "hybrid" && (method_inputs["components"].blank? || components.include?("percentage")))

    def revenue_expense_method? = planning_method == "revenue_expense" || (planning_method == "hybrid" && (method_inputs["components"].blank? || components.include?("revenue_expense")))

    def zero_based_method? = planning_method == "zero_based" || (planning_method == "hybrid" && components.include?("zero_based"))

    # Whether a period-specific override (§7) can apply at all: only a recurring, actively tracked budget
    # has periods to override. Finance::BudgetActions#set_period_override re-checks this on write.
    def period_override_eligible?(month_start) = BudgetLifecycle.tracks_transactions?(status) && BudgetPeriods.recurring?(period_config_for(month_start)[:kind])

    def period_override_for(on, month_start)
      starts_on = period_window(on, month_start)[:from]
      method_inputs.dig("period_overrides", starts_on.iso8601, "amount")&.then { |value| BigDecimal(value) }
    end

    def percentage_lines
      meta = method_inputs.fetch("percentage_meta", {})
      # jsonb does not keep key order, so each share records its position (legacy shares sort by label after).
      method_inputs.fetch("percentages", {}).sort_by { |label, _| [meta.dig(label, "position") || Float::INFINITY, label] }.map do |label, value|
        {label: label, basis_points: (BigDecimal(value.to_s) * 100).round.to_i, group: meta.dig(label, "group") || "custom", category: meta.dig(label, "category")}
      end
    end

    def funding_basis = method_inputs["funding_basis"].presence || "amount"

    # Planned shares only (no actuals), for forms and previews.
    def percentage_plan
      BudgetMethods.percentage_plan_exact(basis: (funding_basis == "amount") ? amount : nil, basis_source: funding_basis,
        lines: percentage_lines, unit: unit_amount).tap do |plan|
        # Legacy keys read by existing views and Billie previews.
        plan[:allocations] = plan[:lines].map { |line| line.merge(percent: BigDecimal(line[:basis_points]) / 100) }
        plan[:funding_base] = plan[:basis]
      end
    end

    def forecast_lines
      stored = method_inputs.fetch("forecast", {})
      FORECAST_FIELDS.to_h { |key| [key.to_sym, stored.fetch(key, "0").to_d] }
    end

    def revenue_forecast
      return unless method_inputs["forecast"]
      BudgetMethods.revenue_expense_plan(planned: forecast_lines, actual_revenue: nil, actual_expenses: nil, progress: {elapsed_days: 0, total_days: 1})[:planned]
    end

    def goal_input(as_of)
      return unless goal
      {target: goal.target_amount, baseline: method_inputs.fetch("contributed", "0").to_d,
       contributions: Array(method_inputs["contributions"]).map { |entry| {on: Date.iso8601(entry.fetch("on")), amount: entry.fetch("amount").to_d} },
       as_of: as_of, target_date: goal.target_date, frequency: goal.frequency, planned_contribution: method_inputs["planned_contribution"]&.to_d}
    end

    # Legacy reader (view/tests): nil until a contribution has been entered.
    def goal_projection(as_of)
      return unless goal
      return unless method_inputs.key?("contributed") || method_inputs["contributions"].present?
      BudgetMethods.goal_plan(goal_input(as_of))
    end

    def scope_label
      return project.name if project
      category.presence
    end

    # The §7 period config: period_config when set, else the legacy period with the book's month start,
    # plus the starts_on/ends_on columns (Finance::BudgetLifecycle.period_config).
    def period_config_for(month_start) = BudgetLifecycle.period_config(self, month_start)

    # The §8 scope document: scope_rules when set, else the legacy category/project/everything scope.
    def scope_document
      stored = has_attribute?(:scope_rules) ? self[:scope_rules].presence : nil
      stored ? BudgetScopes.normalize(stored) : BudgetScopes.from_legacy(category: category, project_id: project_id)
    end

    def compound_scope? = has_attribute?(:scope_rules) && self[:scope_rules].present?

    # The period window containing `on` (Finance::BudgetPeriods.window). Before the budget starts it is the first
    # window, after it ends the last one; an open-ended window (until_goal_reached, an undated one_time) runs to
    # `on` and is marked open_ended. Legacy month/year budgets get exactly Domain.period_bounds.
    def period_window(on, month_start)
      config = period_config_for(month_start)
      window = BudgetPeriods.window(on, config)
      window ||= BudgetPeriods.window(config[:starts_on], config) if config[:starts_on].is_a?(Date) && on < config[:starts_on]
      window ||= BudgetPeriods.window(config[:ends_on], config) if config[:ends_on].is_a?(Date) && on > config[:ends_on]
      window ||= {from: on, to: on}
      {from: window[:from], to: window[:to] || [on, window[:from]].max, open_ended: window[:to].nil?}
    end

    def period_bounds(on, month_start)
      period_window(on, month_start).values_at(:from, :to)
    end

    # Whether the goal is reached as of `on` (until_goal_reached completion, §7/§12).
    def goal_reached?(on)
      goal.present? && BudgetMethods.goal_plan(goal_input(on))[:achieved] == true
    end

    # The amount available in the period containing `on` (spec §7/§6.2, PWA-048): the plan (or this period's
    # pending override) plus the carry from the adjacent closed period, floored at zero. The carry is
    # Finance::BudgetHistory#carry_into over the effective (restated) closed figures and the sum is
    # Finance::BudgetRollover.available_with_carry -- the definition BudgetHistory#current and
    # Finance::BudgetNotifications use, so the page, the JSON payload, Billie, report facts and alerts agree.
    def period_funding(on, month_start:, tree:, window: period_window(on, month_start))
      planned = period_override_for(on, month_start) || amount
      carried_in = rollover_carry_into(window, tree)
      {planned: planned, carried_in: carried_in, available: BudgetRollover.available_with_carry(planned, carried_in)}
    end

    # Envelope rollover amounts (§6.2) that apply to the period starting on `starts_on` (PWA-049). A rollover is
    # carried into one period: Finance::BudgetActions#set_envelope_rollover stamps each label with the start of
    # the period it was set in (envelope_rollover_periods), and it counts in no other period. A legacy value
    # without a stamp is limited to the period in which it was set, read from the budget's revision history (the
    # latest change to that label's rollover), else from the budget's last update.
    def envelope_rollover_for(starts_on, month_start)
      stored = method_inputs.fetch("envelope_rollover", {})
      return stored if stored.empty?
      stamps = method_inputs.fetch("envelope_rollover_periods", {})
      stored.select do |label, _|
        stamp = stamps[label].presence || legacy_envelope_rollover_start(label, month_start)&.iso8601
        stamp == starts_on.iso8601
      end
    end

    def status_on(on, month_start:, tree:)
      window = period_window(on, month_start)
      from, to = window[:from], window[:to]
      if compound_scope?
        spending = BudgetScopes.new(user, tree: tree).spending(scope_document, currency: planning_currency, window: {from: from, to: to})
        spent, missing = spending[:spent], spending[:missing_ids].size
      else
        values = Fx::LedgerValues.new(currency: planning_currency)
        spent = -values.sum(spending_scope(from, to, tree))
        missing = values.missing_ids.size
      end
      funding = period_funding(on, month_start: month_start, tree: tree, window: window)
      status = with_amount(funding[:available]) { Domain.budget_status(spent, amount, alert_percent) }.merge(from: from, to: to, missing: missing)
      status = status.merge(planned: funding[:planned], carried_in: funding[:carried_in]) unless funding[:carried_in].zero?
      window[:open_ended] ? status.merge(open_ended: true) : status
    end

    # The method-specific dashboard (§14) and monitoring (§16): planned vs actual, pace forecast,
    # unallocated funding, goal progress, revenue variance — whichever the method defines. Actuals are
    # converted into the planning currency through the shared exchange-rate service; transactions without
    # a usable rate are counted in fx[:missing] and never valued 1:1 (§17). The period's available amount
    # (period_funding: a pending override (§7) or the plan, plus the rollover carry) temporarily substitutes
    # for `amount` here and in status_on, never persisted: it adjusts only this one period's monitoring, not
    # the recurring plan.
    def method_status(on, month_start:, tree:)
      window = period_window(on, month_start)
      from, to = window[:from], window[:to]
      actuals = Actuals.new(self, from, to, tree, on, month_start: month_start)
      progress = {elapsed_days: (on < from) ? 0 : ([on, to].min - from).to_i + 1, total_days: (to - from).to_i + 1}
      funding = period_funding(on, month_start: month_start, tree: tree, window: window)
      status = with_amount(funding[:available]) {
        case planning_method
        when "category" then category_status(actuals, progress)
        when "envelope" then envelope_status(actuals)
        when "percentage" then percentage_status(actuals)
        when "zero_based" then zero_based_status(actuals, progress)
        when "goal" then goal ? BudgetMethods.goal_plan(goal_input(on)) : {method: "goal", level: "insufficient_data", issues: [BudgetMethods.issue("missing_goal")]}
        when "revenue_expense" then revenue_expense_status(actuals, progress)
        when "hybrid" then hybrid_status(actuals, progress, on)
        else BudgetMethods.spending_limit_status(limit: amount, actual: actuals.spent, alert_percent: alert_percent, progress: progress, missing_valuations: actuals.missing)
        end
      }
      status = status.merge(planned: funding[:planned], carried_in: funding[:carried_in]) unless funding[:carried_in].zero?
      status = status.merge(from: from, to: to, progress: progress, currency: planning_currency,
        fx: {currency: planning_currency, missing: actuals.missing, converted: actuals.converted})
      window[:open_ended] ? status.merge(open_ended: true) : status
    end

    # Errors that make the saved plan contradictory for its method (checked on every plan write).
    def plan_issues(tree: CategoryTree.new(user))
      issues = case planning_method
      when "category" then BudgetMethods.validate_category_lines(amount, category_lines(nil, tree))
      when "envelope" then BudgetMethods.validate_envelopes(amount, envelope_inputs(nil, tree))
      when "percentage" then BudgetMethods.validate_percentage_lines(percentage_lines)
      when "zero_based" then BudgetMethods.validate_zero_based_lines(amount, zero_based_lines(nil))
      when "goal" then goal ? BudgetMethods.validate_goal(goal_input(Date.current)) : []
      when "revenue_expense" then BudgetMethods.validate_revenue_expense(forecast_lines) + BudgetMethods.validate_revenue_expense_lines(forecast_line_rows(nil))
      when "hybrid" then hybrid_issues(tree)
      else []
      end
      issues.select { |entry| entry[:severity] == "error" }
    end

    # Errors that block moving to scheduled/active: the plan must be complete for its method.
    def activation_issues(tree: CategoryTree.new(user))
      issues = plan_issues(tree: tree)
      case planning_method
      when "zero_based" then issues += BudgetMethods.zero_based_activation_issues(amount, zero_based_lines(nil)).select { |entry| entry[:code] == "not_balanced" }
      when "goal" then issues << BudgetMethods.issue("missing_goal") unless goal
      when "percentage" then issues << BudgetMethods.issue("missing_shares") if percentage_lines.empty?
      when "category", "envelope" then issues << BudgetMethods.issue("missing_lines") if allocations.empty?
      when "revenue_expense" then issues << BudgetMethods.issue("missing_forecast") unless method_inputs["forecast"]
      when "hybrid" then issues += BudgetMethods.validate_hybrid_components(components)
      end
      issues.uniq
    end

    # Actual amounts in the planning currency for one budget period, computed once per status.
    class Actuals
      attr_reader :missing, :converted, :tree, :from, :month_start

      def initialize(budget, from, to, tree, on, month_start: nil)
        @budget, @from, @to, @tree, @on, @month_start = budget, from, to, tree, on, month_start
        @values = Fx::LedgerValues.new(currency: budget.planning_currency)
        @by_category = @values.grouped(budget.spending_scope(from, to, tree), :category).transform_values { |value| -value }
        @missing = @values.missing_ids.size
        @converted = @values.evidence.size
      end

      def spent = @by_category.values.sum(0.to_d)

      def subtree(category)
        names = folded_subtree(category)
        @by_category.sum(0.to_d) { |name, value| names.include?(name.to_s.downcase) ? value : 0 }
      end

      def unplanned(categories)
        covered = categories.compact.flat_map { |category| folded_subtree(category).to_a }.to_set
        @by_category.sum(0.to_d) { |name, value| covered.include?(name.to_s.downcase) ? 0 : value }
      end

      def income = income_by_category.values.sum(0.to_d)

      # Spending is matched to categories case-insensitively (spending_scope), so a row stored with another case
      # still belongs to its category here instead of showing up as unplanned.
      def folded_subtree(category) = @tree.subtree(category).map { |name| name.to_s.downcase }.to_set

      # The income-side mirror of `subtree`, for a revenue & expense line's actual (§6.7).
      def income_subtree(category)
        names = folded_subtree(category)
        income_by_category.sum(0.to_d) { |name, value| names.include?(name.to_s.downcase) ? value : 0 }
      end

      def income_by_category
        @income_by_category ||= begin
          values = Fx::LedgerValues.new(currency: @budget.planning_currency)
          scope = Transaction.included.income_kind.where(user_id: @budget.user_id, booked_on: @from..@to)
          scope = scope.where(project_id: @budget.project_id) if @budget.project_id
          projects = Array(@budget.scope_document.dig("include", "projects"))
          scope = scope.where(project_id: projects.map(&:to_i)) if @budget.compound_scope? && projects.any?
          grouped = values.grouped(scope, :category)
          @missing += values.missing_ids.size
          grouped
        end
      end

      # Spending in a sub-window ending on the as-of day (a hybrid's daily/weekly limit).
      def window_spent(window)
        from = (window == "day") ? @on : @on - (@on.cwday - 1)
        values = Fx::LedgerValues.new(currency: @budget.planning_currency)
        -values.sum(@budget.spending_scope([from, @from].max, [@on, @to].min, @tree))
      end
    end

    # Spending rows in the budget's scope: the compound §8 scope (Finance::BudgetScopes) when scope_rules is set,
    # otherwise the legacy category subtree / project / everything.
    def spending_scope(from, to, tree)
      return BudgetScopes.new(user, tree: tree).relation(scope_document, window: {from: from, to: to}) if compound_scope?
      entries = Transaction.included.expense_kind.where(user_id: user_id, booked_on: from..to)
      # Case-insensitive, like BudgetScopes (which BudgetHistory uses for the same budget), so both report the same spending.
      entries = entries.where("LOWER(finance_transactions.category) IN (?)", tree.with_children(category).map(&:downcase)) if category.present?
      entries = entries.where(project_id: project_id) if project_id
      entries
    end

    private

    # Carry into `window` from the closed period right before it (Finance::BudgetHistory#carry_into). Only the
    # closed rows that end before the window count, so a past period reads the carry it actually received.
    def rollover_carry_into(window, tree)
      return 0.to_d if new_record? || window[:open_ended] || !BudgetPeriod.available?
      history = BudgetHistory.new(user, tree: tree || CategoryTree.new(user))
      closed = history.closed_records(self).select { |record| record[:to] < window[:from] }
      history.carry_into(self, {from: window[:from], to: window[:to]}, closed).to_d
    end

    # Start of the period an unstamped (legacy) envelope rollover was set in: the latest revision that changed
    # that label's rollover, else the budget's last update.
    def legacy_envelope_rollover_start(label, month_start)
      changed = revisions.reorder(id: :desc).limit(200).find do |revision|
        snapshot = revision.snapshot.to_h
        snapshot.dig("after", "method_inputs", "envelope_rollover", label) != snapshot.dig("before", "method_inputs", "envelope_rollover", label)
      end
      at = changed&.created_at || updated_at
      zone = user&.time_zone.presence || User::FINANCE_DEFAULT_TIME_ZONE
      at && period_window(BudgetPeriods.local_date(at, zone), month_start)[:from]
    end

    # Runs the block with `amount` temporarily replaced (in memory only, never saved) when `value` is
    # given; a no-op otherwise. Used by status_on/method_status to apply a period override (§7).
    def with_amount(value)
      return yield unless value
      original = self[:amount]
      begin
        self[:amount] = value
        yield
      ensure
        self[:amount] = original
      end
    end

    def ancestors(tree, name)
      tree ? tree.path_names(name)[0..-2] : []
    end

    def category_lines(actuals, tree = actuals&.tree)
      allocations.map do |line|
        {label: line.label, category: line.category, ancestors: line.category ? ancestors(tree, line.category) : [], planned: line.planned_amount,
         actual: (actuals && line.category) ? actuals.subtree(line.category) : 0.to_d}
      end
    end

    # With actuals, only the rollover carried into the period being measured (envelope_rollover_for); without
    # them (plan validation) every stored value is checked.
    def envelope_inputs(actuals, tree = actuals&.tree)
      rollover = actuals ? envelope_rollover_for(actuals.from, actuals.month_start) : method_inputs.fetch("envelope_rollover", {})
      allocations.map do |line|
        {label: line.label, category: line.category, ancestors: line.category ? ancestors(tree, line.category) : [], allocated: line.planned_amount,
         rollover: rollover.fetch(line.label, "0").to_d, spent: (actuals && line.category) ? actuals.subtree(line.category) : 0.to_d}
      end
    end

    def zero_based_lines(actuals)
      allocations.map do |line|
        {label: line.label, kind: line.kind.presence || "spending", planned: line.planned_amount, category: line.category,
         actual: (actuals && line.category) ? actuals.subtree(line.category) : nil}
      end
    end

    # Named revenue/expense lines (§6.7): a line's actual is its own category's subtree, on the revenue
    # or expense side depending on `kind` -- a line with no category is tracked manually (no actual).
    def forecast_line_rows(actuals)
      allocations.map do |line|
        actual = if actuals && line.category
          (line.kind == "revenue") ? actuals.income_subtree(line.category) : actuals.subtree(line.category)
        end
        {label: line.label, kind: line.kind, category: line.category, planned: line.planned_amount, actual: actual}
      end
    end

    def category_status(actuals, progress)
      lines = category_lines(actuals)
      BudgetMethods.category_plan(total: amount, lines: lines, unplanned_actual: actuals.unplanned(lines.map { |line| line[:category] }),
        alert_percent: alert_percent, progress: progress, missing_valuations: actuals.missing)
    end

    def envelope_status(actuals)
      BudgetMethods.envelope_plan(funding: amount, envelopes: envelope_inputs(actuals), alert_percent: alert_percent)
    end

    def percentage_status(actuals)
      basis = if funding_basis == "income"
        actuals.income.then { |income| income.positive? ? income : nil }
      else
        amount
      end
      lines = percentage_lines.map { |line| line.merge(actual: line[:category] ? actuals.subtree(line[:category]) : nil) }
      BudgetMethods.percentage_plan_exact(basis: basis, basis_source: funding_basis, lines: lines, unit: unit_amount)
    end

    def zero_based_status(actuals, progress)
      BudgetMethods.zero_based_plan(available: amount, lines: zero_based_lines(actuals), alert_percent: alert_percent, progress: progress)
    end

    def revenue_expense_status(actuals, progress)
      BudgetMethods.revenue_expense_plan(planned: forecast_lines, actual_revenue: actuals.income, actual_expenses: actuals.spent,
        lines: forecast_line_rows(actuals), progress: progress, missing_valuations: actuals.missing)
    end

    def hybrid_input(actuals, progress, on, tree = actuals&.tree)
      parts = components
      input = {components: parts, total: amount, alert_percent: alert_percent, progress: progress, missing_valuations: actuals&.missing || 0}
      if parts.include?("category")
        lines = category_lines(actuals, tree)
        input[:category] = {lines: lines, unplanned_actual: actuals ? actuals.unplanned(lines.map { |line| line[:category] }) : 0.to_d}
      end
      input[:envelope] = {envelopes: envelope_inputs(actuals, tree)} if parts.include?("envelope")
      if parts.include?("percentage")
        basis = if funding_basis == "income" && actuals
          actuals.income.then { |income| income.positive? ? income : nil }
        else
          amount
        end
        input[:percentage] = {basis: basis, basis_source: funding_basis, unit: unit_amount,
                              lines: percentage_lines.map { |line| line.merge(actual: (actuals && line[:category]) ? actuals.subtree(line[:category]) : nil) }}
      end
      input[:goal] = goal_input(on) if parts.include?("goal") && goal
      if parts.include?("revenue_expense")
        input[:revenue_expense] = {planned: forecast_lines, actual_revenue: actuals&.income, actual_expenses: actuals&.spent, lines: forecast_line_rows(actuals)}
      end
      if parts.include?("simple") && (limit = method_inputs["limit"])
        window = limit.fetch("window", "period")
        window_progress = case window
        when "day" then {elapsed_days: 1, total_days: 1}
        when "week" then {elapsed_days: on.cwday, total_days: 7}
        else progress
        end
        actual = if actuals
          (window == "period") ? actuals.spent : actuals.window_spent(window)
        else
          0.to_d
        end
        input[:limit] = {amount: limit.fetch("amount").to_d, window: window, actual: actual, progress: window_progress}
      end
      input
    end

    def hybrid_status(actuals, progress, on)
      BudgetMethods.hybrid_plan(hybrid_input(actuals, progress, on))
    end

    def hybrid_issues(tree)
      return [] if method_inputs["components"].blank? # legacy hybrid budgets: components inferred, nothing to contradict yet
      BudgetMethods.hybrid_plan(hybrid_input(nil, {elapsed_days: 0, total_days: 1}, Date.current, tree))[:issues]
    end

    def inferred_components
      found = []
      found << "envelope" if allocations.any?
      found << "percentage" if method_inputs["percentages"].present?
      found << "revenue_expense" if method_inputs["forecast"].present?
      found << "goal" if goal
      found
    end

    def one_scope
      errors.add(:base, :one_scope) if category.present? && project_id.present?
      errors.add(:base, lifecycle_message("scope_conflict")) if compound_scope? && (category.present? || project_id.present?)
    end

    def period_supported
      if !Domain::BUDGET_PERIOD_KINDS.include?(period.to_s)
        errors.add(:period, :inclusion)
      elsif !self.class.storable_periods.include?(period.to_s)
        errors.add(:period, lifecycle_message("period_kind_unavailable"))
      end
    end

    # The §7/§8/§18 settings are checked with the same problem codes as their TypeScript twins.
    def lifecycle_settings_valid
      return unless has_attribute?(:period_config)
      if self[:period_config].present?
        config = self[:period_config].merge({"starts_on" => starts_on&.iso8601, "ends_on" => ends_on&.iso8601}.compact)
        BudgetPeriods.problems(config).each { |code| errors.add(:period, lifecycle_message("period_#{code}")) }
        errors.add(:period, lifecycle_message("period_mismatch")) if BudgetPeriods.config(self[:period_config])[:kind] != period.to_s
      end
      errors.add(:ends_on, lifecycle_message("period_ends_before_starts")) if starts_on && ends_on && ends_on < starts_on
      BudgetScopes.problems(self[:scope_rules]).each { |code| errors.add(:base, lifecycle_message("scope_#{code}")) } if self[:scope_rules].present?
      BudgetRollover.problems(self[:rollover_policy]).each { |code| errors.add(:base, lifecycle_message("rollover_#{code}")) } if self[:rollover_policy].present?
      BudgetNotifications.problems(self[:notification_preferences]).each { |code| errors.add(:base, lifecycle_message("notification_#{code}")) } if self[:notification_preferences].present?
      automation_problems.each { |code| errors.add(:base, lifecycle_message(code)) }
    end

    def automation_problems
      raw = self[:automation].to_h
      return [] if raw.empty?
      keys = raw.keys.map { |key| key.to_s.underscore }
      problems = []
      problems << "automation_invalid" if (keys - BudgetNotifications::AUTOMATION_DEFAULTS.keys).any?
      problems << "automation_invalid" unless raw.values.all? { |value| value == true || value == false }
      problems.uniq
    end

    def lifecycle_message(code)
      I18n.t("budget_planning.issues.#{code}", default: I18n.t("budget_planning.invalid"))
    end

    def same_owner
      errors.add(:project, :same_owner) if project && project.user_id != user_id
    end

    def known_currency
      errors.add(:currency, :inclusion) if currency.present? && !Fx::Registry::UNITS.key?(currency)
    end
  end
end
