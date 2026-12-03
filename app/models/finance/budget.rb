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

    TRANSITIONS = {
      "draft" => %w[scheduled active archived], "scheduled" => %w[active archived],
      "active" => %w[paused completed archived], "paused" => %w[active archived],
      "completed" => %w[archived], "archived" => []
    }.freeze

    validates :period, inclusion: {in: Domain::BUDGET_PERIODS}
    validates :amount, numericality: {greater_than: 0, less_than: 10**13}
    validates :alert_percent, numericality: {only_integer: true, in: 1..100}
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
      return unless goal && (method_inputs.key?("contributed") || method_inputs["contributions"].present?)
      BudgetMethods.goal_plan(goal_input(as_of))
    end

    def scope_label
      return project.name if project
      category.presence
    end

    def period_bounds(on, month_start)
      Domain.period_bounds(on, period, month_start)
    end

    def status_on(on, month_start:, tree:)
      from, to = period_bounds(on, month_start)
      values = Fx::LedgerValues.new(currency: planning_currency)
      spent = -values.sum(spending_scope(from, to, tree))
      Domain.budget_status(spent, amount, alert_percent).merge(from: from, to: to, missing: values.missing_ids.size)
    end

    # The method-specific dashboard (§14) and monitoring (§16): planned vs actual, pace forecast,
    # unallocated funding, goal progress, revenue variance — whichever the method defines. Actuals are
    # converted into the planning currency through the shared exchange-rate service; transactions without
    # a usable rate are counted in fx[:missing] and never valued 1:1 (§17).
    def method_status(on, month_start:, tree:)
      from, to = period_bounds(on, month_start)
      actuals = Actuals.new(self, from, to, tree, on)
      progress = {elapsed_days: (on < from) ? 0 : ([on, to].min - from).to_i + 1, total_days: (to - from).to_i + 1}
      status = case planning_method
      when "category" then category_status(actuals, progress)
      when "envelope" then envelope_status(actuals)
      when "percentage" then percentage_status(actuals)
      when "zero_based" then zero_based_status(actuals, progress)
      when "goal" then goal ? BudgetMethods.goal_plan(goal_input(on)) : {method: "goal", level: "insufficient_data", issues: [BudgetMethods.issue("missing_goal")]}
      when "revenue_expense" then revenue_expense_status(actuals, progress)
      when "hybrid" then hybrid_status(actuals, progress, on)
      else BudgetMethods.spending_limit_status(limit: amount, actual: actuals.spent, alert_percent: alert_percent, progress: progress, missing_valuations: actuals.missing)
      end
      status.merge(from: from, to: to, progress: progress, currency: planning_currency,
        fx: {currency: planning_currency, missing: actuals.missing, converted: actuals.converted})
    end

    # Errors that make the saved plan contradictory for its method (checked on every plan write).
    def plan_issues(tree: CategoryTree.new(user))
      issues = case planning_method
      when "category" then BudgetMethods.validate_category_lines(amount, category_lines(nil, tree))
      when "envelope" then BudgetMethods.validate_envelopes(amount, envelope_inputs(nil, tree))
      when "percentage" then BudgetMethods.validate_percentage_lines(percentage_lines)
      when "zero_based" then BudgetMethods.validate_zero_based_lines(amount, zero_based_lines(nil))
      when "goal" then goal ? BudgetMethods.validate_goal(goal_input(Date.current)) : []
      when "revenue_expense" then BudgetMethods.validate_revenue_expense(forecast_lines)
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
      attr_reader :missing, :converted, :tree

      def initialize(budget, from, to, tree, on)
        @budget, @from, @to, @tree, @on = budget, from, to, tree, on
        @values = Fx::LedgerValues.new(currency: budget.planning_currency)
        @by_category = @values.grouped(budget.spending_scope(from, to, tree), :category).transform_values { |value| -value }
        @missing = @values.missing_ids.size
        @converted = @values.evidence.size
      end

      def spent = @by_category.values.sum(0.to_d)

      def subtree(category)
        names = @tree.subtree(category).to_set
        @by_category.sum(0.to_d) { |name, value| names.include?(name) ? value : 0 }
      end

      def unplanned(categories)
        covered = categories.compact.flat_map { |category| @tree.subtree(category) }.to_set
        @by_category.sum(0.to_d) { |name, value| covered.include?(name) ? 0 : value }
      end

      def income
        @income ||= begin
          values = Fx::LedgerValues.new(currency: @budget.planning_currency)
          scope = Transaction.included.income_kind.where(user_id: @budget.user_id, booked_on: @from..@to)
          scope = scope.where(project_id: @budget.project_id) if @budget.project_id
          sum = values.sum(scope)
          @missing += values.missing_ids.size
          sum
        end
      end

      # Spending in a sub-window ending on the as-of day (a hybrid's daily/weekly limit).
      def window_spent(window)
        from = (window == "day") ? @on : @on - (@on.cwday - 1)
        values = Fx::LedgerValues.new(currency: @budget.planning_currency)
        -values.sum(@budget.spending_scope([from, @from].max, [@on, @to].min, @tree))
      end
    end

    def spending_scope(from, to, tree)
      entries = Transaction.included.expense_kind.where(user_id: user_id, booked_on: from..to)
      entries = entries.where(category: tree.with_children(category)) if category.present?
      entries = entries.where(project_id: project_id) if project_id
      entries
    end

    private

    def ancestors(tree, name)
      tree ? tree.path_names(name)[0..-2] : []
    end

    def category_lines(actuals, tree = actuals&.tree)
      allocations.map do |line|
        {label: line.label, category: line.category, ancestors: line.category ? ancestors(tree, line.category) : [], planned: line.planned_amount,
         actual: (actuals && line.category) ? actuals.subtree(line.category) : 0.to_d}
      end
    end

    def envelope_inputs(actuals, tree = actuals&.tree)
      rollover = method_inputs.fetch("envelope_rollover", {})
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

    def category_status(actuals, progress)
      lines = category_lines(actuals)
      BudgetMethods.category_plan(total: amount, lines: lines, unplanned_actual: actuals.unplanned(lines.map { |line| line[:category] }),
        alert_percent: alert_percent, progress: progress, missing_valuations: actuals.missing)
    end

    def envelope_status(actuals)
      BudgetMethods.envelope_plan(funding: amount, envelopes: envelope_inputs(actuals), alert_percent: alert_percent)
    end

    def percentage_status(actuals)
      basis = (funding_basis == "income") ? actuals.income.then { |income| income.positive? ? income : nil } : amount
      lines = percentage_lines.map { |line| line.merge(actual: line[:category] ? actuals.subtree(line[:category]) : nil) }
      BudgetMethods.percentage_plan_exact(basis: basis, basis_source: funding_basis, lines: lines, unit: unit_amount)
    end

    def zero_based_status(actuals, progress)
      BudgetMethods.zero_based_plan(available: amount, lines: zero_based_lines(actuals), alert_percent: alert_percent, progress: progress)
    end

    def revenue_expense_status(actuals, progress)
      BudgetMethods.revenue_expense_plan(planned: forecast_lines, actual_revenue: actuals.income, actual_expenses: actuals.spent,
        progress: progress, missing_valuations: actuals.missing)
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
        basis = (funding_basis == "income" && actuals) ? actuals.income.then { |income| income.positive? ? income : nil } : amount
        input[:percentage] = {basis: basis, basis_source: funding_basis, unit: unit_amount,
                              lines: percentage_lines.map { |line| line.merge(actual: (actuals && line[:category]) ? actuals.subtree(line[:category]) : nil) }}
      end
      input[:goal] = goal_input(on) if parts.include?("goal") && goal
      if parts.include?("revenue_expense")
        input[:revenue_expense] = {planned: forecast_lines, actual_revenue: actuals&.income, actual_expenses: actuals&.spent}
      end
      if parts.include?("simple") && (limit = method_inputs["limit"])
        window = limit.fetch("window", "period")
        window_progress = case window
        when "day" then {elapsed_days: 1, total_days: 1}
        when "week" then {elapsed_days: on.cwday, total_days: 7}
        else progress
        end
        actual = actuals ? ((window == "period") ? actuals.spent : actuals.window_spent(window)) : 0.to_d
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
    end

    def same_owner
      errors.add(:project, :same_owner) if project && project.user_id != user_id
    end

    def known_currency
      errors.add(:currency, :inclusion) if currency.present? && !Fx::Registry::UNITS.key?(currency)
    end
  end
end
