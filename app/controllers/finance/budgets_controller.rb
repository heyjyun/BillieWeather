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
    NOTIFICATION_LIMIT = 20
    OPERATIONS = %w[allocate remove_allocation transfer goal percentage percentage_preset funding_basis forecast forecast_line contributed
      record_contribution components limit envelope_rollover change_method transition period_override view].freeze
    Stale = Data.define(:ok, :budget, :errors, :stale)

    def index
      @templates = BudgetTemplate.where(user_id: current_user.id).order(:name, :id)
      @draft = params[:template_id].present? ? @templates.find(params[:template_id]).draft : {}
      # Duplicate an existing budget (spec §5.4.4/§11): prefills the same quick-create form a template
      # does, through the same BudgetTemplate#draft shape, so the person picks a new scope or period
      # (the scope+period combination is unique) before the normal #create path saves it.
      @draft = BudgetTemplate.from_budget(current_user.finance_budgets.find(params[:duplicate_id])).draft if params[:duplicate_id].present? && @draft.blank?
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
      @notifications = recent_notifications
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

    # Every plan operation is a Finance::BudgetActions method; unknown operations are a 400 for HTML and JSON.
    # An optional `version` (the budget's updated_at as sent with the form/page) makes the write refuse a
    # replayed or stale submission (409 / alert) instead of applying it twice (finding S2).
    def update
      values = params.require(:budget).permit(:operation, :period, :amount, :alert_percent, :label, :from_label,
        :to_label, :target_amount, :target_date, :frequency, :status, :reason, :percent, :category, :kind, :group,
        :method, :preset, :basis, :planned_contribution, :on, :window, :version, :starts_on, :view,
        forecast: Budget::FORECAST_FIELDS, components: [], labels: BudgetMethods::PERCENTAGE_GROUPS)
      id = params[:id]
      operation = values[:operation].presence
      raise ActionController::BadRequest unless operation.nil? || OPERATIONS.include?(operation)
      result = with_expected_version(id, values[:version]) { apply_operation(operation, id, values) }
      destination = operation ? finance_budgets_path(plan: id, anchor: "budget-plan") : finance_budgets_path
      respond_with_result(result, destination, :ok)
    end

    def destroy
      budget_actions.delete(params[:id])
      respond_to do |format|
        format.json { head :no_content }
        format.html { redirect_to finance_budgets_path, notice: I18n.t("billie.ledger.budgets.deleted") }
      end
    end

    def self.version_of(budget) = budget.updated_at&.utc&.iso8601(6)

    private

    def apply_operation(operation, id, values)
      case operation
      when "allocate" then budget_actions.allocate(id, label: values[:label], amount: values[:amount], category: values[:category].presence, kind: values[:kind].presence)
      when "remove_allocation" then budget_actions.remove_allocation(id, label: values[:label])
      when "transfer" then budget_actions.transfer(id, from_label: values[:from_label], to_label: values[:to_label], amount: values[:amount])
      when "goal"
        planned = values.key?(:planned_contribution) ? values[:planned_contribution].to_s : :keep
        budget_actions.set_goal(id, target_amount: values[:target_amount], target_date: values[:target_date], frequency: values[:frequency], planned_contribution: planned)
      when "percentage" then budget_actions.percentage(id, label: values[:label], percent: values[:percent], group: values[:group].presence, category: values[:category].presence)
      when "percentage_preset" then budget_actions.apply_percentage_preset(id, preset: values[:preset].presence || "50_30_20", labels: values[:labels].to_h)
      when "funding_basis" then budget_actions.set_funding_basis(id, basis: values[:basis])
      when "forecast" then budget_actions.forecast(id, inputs: values.require(:forecast).to_h)
      when "forecast_line" then budget_actions.forecast_line(id, label: values[:label], amount: values[:amount], kind: values[:kind], category: values[:category].presence)
      when "contributed" then budget_actions.goal_contribution(id, amount: values[:amount])
      when "record_contribution" then budget_actions.record_contribution(id, amount: values[:amount], on: values[:on].presence)
      when "components" then budget_actions.set_components(id, components: Array(values[:components]).compact_blank)
      when "limit" then budget_actions.set_limit(id, amount: values[:amount], window: values[:window])
      when "envelope_rollover" then budget_actions.set_envelope_rollover(id, label: values[:label], amount: values[:amount])
      when "change_method" then budget_actions.change_method(id, method: values[:method].to_s)
      when "period_override" then budget_actions.set_period_override(id, starts_on: values[:starts_on], amount: values[:amount])
      when "view" then budget_actions.set_view(id, view: values[:view])
      when "transition" then budget_actions.transition_status(id, status: values[:status], reason: values[:reason])
      else budget_actions.update(id, period: values[:period], amount: values[:amount], alert_percent: values[:alert_percent])
      end
    end

    # Holds the budget's row lock across the version check and the write, so two identical submissions
    # cannot both pass the check. A failed action rolls back everything it did inside this transaction.
    def with_expected_version(id, version)
      return yield if version.blank?
      outcome = nil
      Budget.transaction do
        budget = current_user.finance_budgets.lock.find(id)
        unless self.class.version_of(budget) == version.to_s
          outcome = Stale.new(ok: false, budget: budget, errors: [I18n.t("billie.budgets_home.stale")], stale: true)
          raise ActiveRecord::Rollback
        end
        outcome = yield
        raise ActiveRecord::Rollback unless outcome.ok
      end
      outcome
    end

    def budget_actions
      @budget_actions ||= Finance::BudgetActions.new(current_user)
    end

    def respond_with_result(result, destination, status)
      respond_to do |format|
        format.json do
          if result.ok
            budget = result.budget.reload
            render json: {budget: budget_json(budget, status_for(budget))}, status: status
          elsif result.respond_to?(:stale)
            render json: {errors: result.errors, version: self.class.version_of(result.budget.reload)}, status: :conflict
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

    # W12 (§6.6/§8): a single tag or account scope, the same §8 compound scope (BudgetScopes) a richer
    # Billie-built budget uses, reached here as one more legacy-shaped `scope` value (resolve_scope).
    def scope_options
      [{value: "", label: I18n.t("billie.ledger.budgets.total"), group: "total"}] +
        @tree.options("expense", label: helpers.method(:finance_label))
          .reject { |_label, name| name == Finance::Transaction::UNCATEGORIZED }
          .map { |label, name| {value: "category:#{name}", label: label, group: "category"} } +
        @projects.map { |project| {value: "project:#{project.id}", label: project.name, group: "project"} } +
        current_user.finance_tags.active.ordered.map { |tag| {value: "tag:#{tag.id}", label: tag.name, group: "tag"} } +
        current_user.finance_bank_accounts.active.ordered.map { |account| {value: "account:#{account.id}", label: account.name, group: "account"} }
    end

    def scope_label(budget)
      return budget.project.name if budget.project
      return helpers.finance_label(budget.category) if budget.category.present?
      if budget.compound_scope?
        tag_id = budget.scope_document.dig("include", "tags")&.first
        return "#{I18n.t("billie.ledger.fields.tags")}: #{current_user.finance_tags.find_by(id: tag_id)&.name}" if tag_id
        account_id = budget.scope_document.dig("include", "accounts")&.first
        return "#{I18n.t("billie.ledger.fields.account")}: #{current_user.finance_bank_accounts.find_by(id: account_id)&.name}" if account_id
      end
      I18n.t("billie.ledger.budgets.total")
    end

    def cents(value) = (BigDecimal(value.to_s) * 100).round.to_i

    def budget_json(budget, status)
      {
        id: budget.id.to_s, period: budget.period, category: budget.category, project_id: budget.project_id&.to_s,
        project_name: budget.project&.name, label: scope_label(budget), amount_cents: cents(budget.amount),
        alert_percent: budget.alert_percent, method: budget[:method], status: budget.status, view: budget.view_preference.presence || "card",
        from: status[:from].iso8601, to: status[:to].iso8601, spent_cents: cents(status[:spent]),
        remaining_cents: cents(status[:remaining]), ratio: status[:ratio].finite? ? status[:ratio] : nil, level: status[:level],
        missing: status[:missing].to_i, updated_at: budget.updated_at&.iso8601, version: self.class.version_of(budget)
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

    # W4 (§18): unread/undismissed notification events written by the scheduled
    # Finance::BudgetMaintenanceJob (Finance::BudgetNotifications#evaluate). The row is the only source of
    # truth; the client builds its own copy from `kind` + `payload` (see budgetsHome.json's `notifications`).
    def recent_notifications
      Finance::BudgetNotification.unread.where(user_id: current_user.id)
        .includes(budget: :project).order(created_at: :desc).limit(NOTIFICATION_LIMIT).to_a
    end

    def notification_json(notification)
      {id: notification.id.to_s, at: notification.created_at.iso8601, budget_label: scope_label(notification.budget),
       kind: notification.kind, payload: notification.payload}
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
        notifications: @notifications.map { |notification| notification_json(notification) },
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
          drafts: finance_budget_drafts_path(format: nil),
          dismiss_notification: finance_budget_notification_path("__ID__", format: :json)
        }
      }
    end
  end
end
