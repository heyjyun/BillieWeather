module Finance
  # JSON surface of Finance::BudgetDrafts for the Budgets page draft workspace (PlanWithBillie). Every
  # decision — validation, binding to user/book/environment, expiry, idempotency, explicit confirmation —
  # is the service's; this controller only maps results to HTTP. Session-authenticated and CSRF-protected
  # like every Finance::BaseController JSON endpoint; the user is always current_user, never a param.
  class BudgetDraftsController < BaseController
    STATUS = {"not_found" => :not_found, "forbidden" => :forbidden, "wrong_book" => :forbidden, "wrong_environment" => :forbidden,
              "expired" => :gone, "stale_proposal" => :conflict, "idempotency_conflict" => :conflict, "changed_since" => :conflict,
              "already_undone" => :conflict, "conflict" => :conflict, "not_draft" => :conflict}.freeze

    def index = render(json: {drafts: drafts.drafts})
    def show = respond(drafts.load(params[:id]))
    def proposal = respond(drafts.propose(plan_param))
    def revise = respond(drafts.revise(params[:token], plan_param))
    def reject = respond(drafts.reject(params[:token]))
    def cancel = respond(drafts.cancel(params[:token]))
    def undo = respond(drafts.undo(params[:undo_token]))
    def destroy = respond(drafts.discard(params[:id], expected_version: params[:expected_version]))

    def confirm
      respond(drafts.confirm(token: params[:token], plan: plan_param, idempotency_key: params[:idempotency_key],
        confirmed: params[:confirmed] == true, activate: params[:activate] != false))
    end

    def activate
      respond(drafts.activate(params[:id], expected_version: params[:expected_version], confirmed: params[:confirmed] == true))
    end

    private

    def drafts = @drafts ||= BudgetDrafts.new(current_user)

    # A JSON object only; values are validated field by field by BudgetDrafts#normalize.
    def plan_param
      raw = params[:plan]
      raw.respond_to?(:to_unsafe_h) ? raw.to_unsafe_h : raw
    end

    def respond(result)
      body = {ok: result.ok, code: result.code, errors: result.errors, warnings: result.warnings, plan: result.plan,
              preview: result.preview, token: result.token, expires_at: result.expires_at, activatable: result.activatable,
              replayed: result.replayed, undo_token: result.undo_token, budget: result.budget && budget_json(result.budget)}.compact
      status = if result.ok then :ok
      elsif result.code == "invalid" || result.code == "not_activatable" then :unprocessable_content
      else STATUS.fetch(result.code, :unprocessable_content)
      end
      render json: body, status: status
    end

    def budget_json(budget)
      {id: budget.id, name: budget.name, status: budget.status, method: budget[:method], period: budget.period,
       amount: budget.amount.to_s("F"), version: drafts.version_of(budget)}
    end
  end
end
