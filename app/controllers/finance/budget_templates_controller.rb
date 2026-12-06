module Finance
  # Budget Template Library API (Budget spec §5): the system library with search, method-specific drafts for
  # system and personal templates, and personal template create (from a budget or from a draft), edit,
  # duplicate and delete. Personal templates are scoped to the signed-in user: another user's id is a 404.
  class BudgetTemplatesController < BaseController
    before_action :load_template, only: [:show, :draft, :update, :destroy, :duplicate]

    # GET /app/budget_templates(.json)            personal templates (legacy shape + full plan)
    def index
      render json: {templates: templates.order(:name, :id).map { |template| representation(template) }}
    end

    # GET /app/budget_templates/library.json?q=&category=   system + personal library, searched and filtered
    def library
      entries = BudgetTemplate.system_templates + templates.order(:name, :id).map(&:library_entry)
      entries = entries.select { |entry| entry["category"] == params[:category] } if params[:category].present?
      results = BudgetTemplate.search(params[:q].to_s.first(200), entries)
      render json: {query: params[:q].to_s, categories: BudgetTemplate::CATEGORIES, count: results.size,
                    templates: results.map { |result| result[:template].except("blueprint").merge("score" => result[:score]) }}
    end

    # GET /app/budget_templates/system/:template_id/draft.json   a real method/period/scope draft
    def system_draft
      template = BudgetTemplate.system_template(params[:template_id])
      raise ActiveRecord::RecordNotFound unless template
      render json: {budget: BudgetTemplate.system_draft(template, **draft_context)}
    end

    def show
      render json: representation(@template)
    end

    # GET /app/budget_templates/:id/draft   legacy budget-form draft plus the full plan, reusable for a new period
    def draft
      render json: {budget: @template.draft, plan: reuse(@template.plan)}
    end

    # POST /app/budget_templates   {template: {budget_id, name, description, category, keywords}} saves a budget's
    # structure; {template: {name, ..., draft: {...}}} creates a custom template from a draft.
    def create
      values = template_params
      if values[:budget_id].present?
        budget = current_user.finance_budgets.find(values[:budget_id])
        @template = BudgetTemplate.from_budget(budget)
        @template.assign_attributes(values.slice(:name, :description, :category, :keywords).compact)
      else
        @template = BudgetTemplate.from_draft(current_user, draft_param || {}, values.slice(:name, :description, :category, :keywords).compact)
      end
      persist(:created)
    end

    def update
      values = template_params
      @template.assign_attributes(values.slice(:name, :description, :category, :keywords, :recommended_method, :recommended_period).compact)
      @template.assign_plan(draft_param) if draft_param
      persist(:ok)
    end

    def duplicate
      @template = @template.duplicate(name: params.dig(:template, :name))
      persist(:created)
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

    def template_params
      params.fetch(:template, {}).permit(:budget_id, :name, :description, :category, :recommended_method, :recommended_period, keywords: [])
    end

    # The draft document is free-form JSON validated by BudgetTemplate#plan_shape, never mass-assigned to columns.
    def draft_param
      raw = params.dig(:template, :draft)
      return nil if raw.blank?
      raw = raw.to_unsafe_h if raw.respond_to?(:to_unsafe_h)
      raw.to_h.deep_stringify_keys.except("templateId")
    end

    def draft_context
      book = Finance::Book.default_for(current_user)
      {today: current_user.finance_today, currency: current_user.finance_profile&.currency, month_start_day: book.month_start_day}
    end

    def reuse(plan)
      period = plan["period"].to_h.dup
      today = current_user.finance_today
      starts, ends = BudgetPeriods.parse_date(period["startsOn"]), BudgetPeriods.parse_date(period["endsOn"])
      if starts && ends
        period["startsOn"], period["endsOn"] = today.iso8601, (today + (ends - starts).to_i).iso8601
      elsif starts
        period["startsOn"] = today.iso8601
      end
      period["anchorDate"] = period["startsOn"] || today.iso8601 if period["kind"] == "biweekly"
      plan.merge("period" => period)
    end

    def representation(template)
      {id: template.id.to_s, name: template.name, description: template.description, category: template.category,
       keywords: Array(template.keywords), draft: template.draft, plan: template.plan, updated_at: template.updated_at}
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
