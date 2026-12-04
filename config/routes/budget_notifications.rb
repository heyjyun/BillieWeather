Rails.application.routes.draw do
  namespace :finance, path: "app" do
    # Dismiss a budget notification (spec §18). The unread list itself rides in BudgetsController#index's
    # page payload, same as history/templates/scopes, so no :index route here. No `defaults: {format: :json}`
    # (unlike budget_drafts/budget_templates): the no-JS fallback's dismiss button posts plain HTML, same
    # as `resources :budgets` above -- the React client asks for JSON explicitly (format: :json).
    resources :budget_notifications, only: [:update]
  end
end
