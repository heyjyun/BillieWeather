module Finance
  class BudgetTemplatesController < BaseController
    before_action :load_template, only: [:draft, :update, :destroy]

    def index
      render json: {templates: templates.order(:name, :id).map { |template| representation(template) }}
    end

    def draft
      render json: {budget: @template.draft}
    end

    def create
      values = params.require(:template).permit(:budget_id, :name, :description)
      budget = current_user.finance_budgets.find(values[:budget_id])
      @template = BudgetTemplate.from_budget(budget)
      @template.assign_attributes(values.slice(:name, :description))
      persist(:created)
    end

    def update
      @template.assign_attributes(params.require(:template).permit(:name, :description, :recommended_method, :recommended_period))
      persist(:ok)
    end

    def destroy
      @template.destroy!
      respond_to do |format|
        format.json { head :no_content }
        format.html { redirect_to finance_budgets_path, notice: I18n.t("billie.ledger.budgets.deleted") }
      end
    end

    private

    def templates = BudgetTemplate.where(user_id: current_user.id)

    def load_template
      @template = templates.find(params[:id])
    end

    def representation(template)
      {id: template.id.to_s, name: template.name, description: template.description, draft: template.draft}
    end

    def persist(status)
      saved = @template.save
      respond_to do |format|
        format.json do
          if saved
            render json: representation(@template), status: status
          else
            render json: {errors: @template.errors.full_messages}, status: :unprocessable_entity
          end
        end
        format.html do
          if saved
            redirect_to finance_budgets_path, notice: I18n.t("billie.ledger.budgets.saved")
          else
            redirect_to finance_budgets_path, alert: @template.errors.full_messages.to_sentence
          end
        end
      end
    end
  end
end
