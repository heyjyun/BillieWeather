module Finance
  # Budgets (预算): a monthly or yearly limit for all spending, one category (with its subcategories)
  # or one project. Progress counts spending net of refunds; 90% (by default) shows a warning.
  class BudgetsController < BaseController
    def index
      @tree = CategoryTree.new(current_user)
      @projects = current_user.finance_projects.active.ordered.to_a
      @budgets = current_user.finance_budgets.includes(:project).order(:period, :category, :id).to_a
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
      permitted = params.require(:budget).permit(:period, :scope, :amount, :alert_percent)
      result = budget_actions.create(scope: permitted[:scope], period: permitted[:period], amount: permitted[:amount], alert_percent: permitted[:alert_percent])
      if result.ok
        redirect_to finance_budgets_path, notice: I18n.t("billie.ledger.budgets.saved")
      else
        redirect_to finance_budgets_path, alert: result.errors.to_sentence
      end
    end

    def update
      permitted = params.require(:budget).permit(:period, :amount, :alert_percent)
      result = budget_actions.update(params[:id], period: permitted[:period], amount: permitted[:amount], alert_percent: permitted[:alert_percent])
      if result.ok
        redirect_to finance_budgets_path, notice: I18n.t("billie.ledger.budgets.saved")
      else
        redirect_to finance_budgets_path, alert: result.errors.to_sentence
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
