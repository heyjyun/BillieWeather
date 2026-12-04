module Finance
  # Budget notification delivery (spec §18): Finance::BudgetNotifications#evaluate (the scheduled
  # Finance::BudgetMaintenanceJob) is the only writer of a notification row. This controller is
  # dismiss-only -- the unread list itself ships embedded in BudgetsController#index's page payload, the
  # same place history/templates/scopes already do, so dismissing just needs the one write before the
  # page reloads that payload. Dismissing never touches a budget's plan or writes a BudgetRevision.
  class BudgetNotificationsController < BaseController
    # PATCH /app/budget_notifications/:id   another user's notification id is a 404, matching every
    # other user-scoped find in this namespace. HTML (the no-JS fallback's dismiss button) redirects
    # back to the list so the dismissed row actually disappears; JSON (the React client) is a bare 204,
    # since BudgetsHome.tsx's `act()` already reloads the whole page payload after any write.
    def update
      notification = Finance::BudgetNotification.where(user_id: current_user.id).find(params[:id])
      notification.update!(read_at: Time.current, dismissed_at: Time.current)
      respond_to do |format|
        format.html { redirect_to finance_budgets_path }
        format.json { head :no_content }
      end
    end
  end
end
