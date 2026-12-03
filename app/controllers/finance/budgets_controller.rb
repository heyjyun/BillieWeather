module Finance
  # Budgets (预算): a monthly or yearly limit for all spending, one category (with its subcategories)
  # or one project. Progress counts spending net of refunds; 90% (by default) shows a warning.
  class BudgetsController < BaseController
    def index
      @templates = BudgetTemplate.where(user_id: current_user.id).order(:name, :id)
      @draft = params[:template_id].present? ? @templates.find(params[:template_id]).draft : {}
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
    end

    def create
      permitted = params.require(:budget).permit(:period, :scope, :amount, :alert_percent, :planning_method)
      result = budget_actions.create(scope: permitted[:scope], period: permitted[:period], amount: permitted[:amount], alert_percent: permitted[:alert_percent], planning_method: permitted[:planning_method] || "simple")
      if result.ok
        redirect_to finance_budgets_path, notice: I18n.t("billie.ledger.budgets.saved")
      else
        redirect_to finance_budgets_path, alert: result.errors.to_sentence
      end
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
      if result.ok
        redirect_to destination, notice: I18n.t("billie.ledger.budgets.saved")
      else
        redirect_to destination, alert: result.errors.to_sentence
      end
    end

    def destroy
      budget_actions.delete(params[:id])
      redirect_to finance_budgets_path, notice: I18n.t("billie.ledger.budgets.deleted")
    end

    private

    def budget_actions
      @budget_actions ||= Finance::BudgetActions.new(current_user)
    end
  end
end
