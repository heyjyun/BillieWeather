module Finance
  # Budgets (预算): a monthly or yearly limit for all spending, one category (with its subcategories)
  # or one project. Progress counts spending net of refunds; 90% (by default) shows a warning.
  #
  # The HTML response is the Budgets homepage host (spec §3): the shared Universal page
  # (clients/universal/src/pages/BudgetsHome.tsx via public/budgets.js) reads its initial state from the
  # host's data-page JSON (#page_payload) and talks to the JSON responses below; the server-rendered
  # fallback inside the host stays functionally complete without JavaScript (same pattern as
  # Finance::RecurringRulesController). Every write goes through Finance::BudgetActions.
  class BudgetsController < BaseController
    HISTORY_LIMIT = 8

    def index
      @templates = BudgetTemplate.where(user_id: current_user.id).order(:name, :id)
      @draft = params[:template_id].present? ? @templates.find(params[:template_id]).draft : {}
      # NextStep's overspend/underbudgeted nudges link here with a suggested limit in minor units.
      @draft = @draft.merge("amount" => (BigDecimal(params[:suggestion]) / 100).to_s("F")) if params[:suggestion].to_s.match?(/\A\d{1,15}\z/) && @draft["amount"].blank?
      @creating = params[:new].present? || @draft.present?
      @tree = CategoryTree.new(current_user)
      @projects = current_user.finance_projects.active.ordered.to_a
      @budgets = current_user.finance_budgets.includes(:project).order(:period, :category, :id).to_a
      @plan = current_user.finance_budgets.find(params[:plan]) if params[:plan].present?
      @month_start = Book.default_for(current_user).month_start_day
      @on = if params[:on].present?
        begin
          Date.iso8601(params[:on])
        rescue
          finance_today
        end
      else
        finance_today
      end
      @statuses = @budgets.to_h { |budget| [budget.id, budget.status_on(@on, month_start: @month_start, tree: @tree)] }
      @scope_options = scope_options
      @history = recent_history
      @payload = page_payload
      respond_to do |format|
        format.html
        format.json { render json: @payload.except(:endpoints) }
      end
    end

    def create
      permitted = params.require(:budget).permit(:period, :scope, :amount, :alert_percent, :planning_method)
      result = budget_actions.create(scope: permitted[:scope], period: permitted[:period], amount: permitted[:amount], alert_percent: permitted[:alert_percent], planning_method: permitted[:planning_method].presence || "simple")
      respond_with_result(result, finance_budgets_path, :created)
    end

    def update
      values = params.require(:budget).permit(:operation, :period, :amount, :alert_percent, :label, :from_label,
        :to_label, :target_amount, :target_date, :frequency, :status, :reason, :percent, forecast: Budget::FORECAST_FIELDS)
      id = params[:id]
      result = case values[:operation]
      when "allocate" then budget_actions.allocate(id, label: values[:label], amount: values[:amount])
      when "transfer" then budget_actions.transfer(id, from_label: values[:from_label], to_label: values[:to_label], amount: values[:amount])
      when "goal" then budget_actions.set_goal(id, target_amount: values[:target_amount], target_date: values[:target_date], frequency: values[:frequency])
      when "percentage" then budget_actions.percentage(id, label: values[:label], percent: values[:percent])
      when "forecast" then budget_actions.forecast(id, inputs: values.require(:forecast).to_h)
      when "contributed" then budget_actions.goal_contribution(id, amount: values[:amount])
      when "transition" then budget_actions.transition_status(id, status: values[:status], reason: values[:reason])
      when nil then budget_actions.update(id, period: values[:period], amount: values[:amount], alert_percent: values[:alert_percent])
      else raise ActionController::BadRequest
      end
      destination = values[:operation] ? finance_budgets_path(plan: id, anchor: "budget-plan") : finance_budgets_path
      respond_with_result(result, destination, :ok)
    end

    def destroy
      budget_actions.delete(params[:id])
      respond_to do |format|
        format.json { head :no_content }
        format.html { redirect_to finance_budgets_path, notice: I18n.t("billie.ledger.budgets.deleted") }
      end
    end

    private

    def budget_actions
      @budget_actions ||= Finance::BudgetActions.new(current_user)
    end

    def respond_with_result(result, destination, status)
      respond_to do |format|
        format.json do
          if result.ok
            budget = result.budget.reload
            render json: {budget: budget_json(budget, status_for(budget))}, status: status
          else
            render json: {errors: result.errors}, status: :unprocessable_entity
          end
        end
        format.html do
          if result.ok
            redirect_to destination, notice: I18n.t("billie.ledger.budgets.saved")
          else
            redirect_to destination, alert: result.errors.to_sentence
          end
        end
      end
    end

    def status_for(budget)
      tree = @tree || CategoryTree.new(current_user)
      month_start = @month_start || Book.default_for(current_user).month_start_day
      budget.status_on(finance_today, month_start: month_start, tree: tree)
    end

    def scope_options
      [{value: "", label: I18n.t("billie.ledger.budgets.total"), group: "total"}] +
        @tree.options("expense", label: helpers.method(:finance_label))
          .reject { |_label, name| name == Finance::Transaction::UNCATEGORIZED }
          .map { |label, name| {value: "category:#{name}", label: label, group: "category"} } +
        @projects.map { |project| {value: "project:#{project.id}", label: project.name, group: "project"} }
    end

    def scope_label(budget)
      return budget.project.name if budget.project
      return helpers.finance_label(budget.category) if budget.category.present?
      I18n.t("billie.ledger.budgets.total")
    end

    def cents(value) = (BigDecimal(value.to_s) * 100).round.to_i

    def budget_json(budget, status)
      {
        id: budget.id.to_s, period: budget.period, category: budget.category, project_id: budget.project_id&.to_s,
        project_name: budget.project&.name, label: scope_label(budget), amount_cents: cents(budget.amount),
        alert_percent: budget.alert_percent, method: budget[:method], status: budget.status,
        from: status[:from].iso8601, to: status[:to].iso8601, spent_cents: cents(status[:spent]),
        remaining_cents: cents(status[:remaining]), ratio: status[:ratio].finite? ? status[:ratio] : nil, level: status[:level],
        missing: status[:missing].to_i, updated_at: budget.updated_at&.iso8601
      }
    end

    def template_json(template)
      draft = template.draft
      {id: template.id.to_s, name: template.name, description: template.description,
       draft: {scope: draft["scope"].to_s, period: draft["period"], planning_method: draft["planning_method"],
               amount: draft["amount"]&.to_s, alert_percent: draft["alert_percent"]&.to_s}}
    end

    # The latest plan revisions across the signed-in person's budgets (spec §12 revision history).
    def recent_history
      BudgetRevision.joins(:budget).where(finance_budgets: {user_id: current_user.id})
        .includes(budget: :project).order(id: :desc).limit(HISTORY_LIMIT).to_a
    end

    def history_json(revision)
      operation = revision.snapshot["operation"].to_s
      {id: revision.id.to_s, at: revision.created_at.iso8601, budget_id: revision.budget_id.to_s, budget_label: scope_label(revision.budget),
       operation: operation, label: I18n.t("budget_planning.#{operation}", default: operation.humanize), reason: revision.reason}
    end

    def page_payload
      {
        locale: I18n.locale, currency: @profile&.currency || "USD", today: @on.iso8601, month_start: @month_start,
        budgets: @budgets.map { |budget| budget_json(budget, @statuses.fetch(budget.id)) },
        scopes: @scope_options,
        periods: Domain::BUDGET_PERIODS.map { |key| {value: key, label: I18n.t("billie.ledger.budgets.periods.#{key}")} },
        methods: Domain::BUDGET_METHODS,
        templates: @templates.map { |template| template_json(template) },
        history: @history.map { |revision| history_json(revision) },
        plan_id: @plan&.id&.to_s,
        draft: @draft.presence && {scope: @draft["scope"].to_s, period: @draft["period"], planning_method: @draft["planning_method"],
                                   amount: @draft["amount"]&.to_s, alert_percent: @draft["alert_percent"]&.to_s},
        endpoints: {
          list: finance_budgets_path(format: :json),
          create: finance_budgets_path(format: :json),
          update: finance_budget_path("__ID__", format: :json),
          destroy: finance_budget_path("__ID__", format: :json),
          templates: finance_budget_templates_path(format: :json),
          template: finance_budget_template_path("__ID__", format: :json),
          plan: finance_budgets_path(plan: "__ID__", anchor: "budget-plan"),
          drafts: finance_budget_drafts_path(format: nil)
        }
      }
    end
  end
end
