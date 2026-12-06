# Universal Feedback System routes (docs/architecture/universal-feedback.md). Appended by
# config/initializers/feedback.rb after config/routes.rb. All answer 404 while Feedback::Flag is off.
Rails.application.routes.draw do
  scope "app/feedback", module: "finance", controller: "feedback_reports", as: "finance_feedback", defaults: {format: :json} do
    get "preview", action: :preview, as: :preview
    get "reports", action: :index, as: :reports
    post "reports", action: :create
    post "reports/:id/withdraw", action: :withdraw, as: :withdraw
    delete "reports/:id", action: :destroy, as: :report
  end
  scope "api/client/v1/feedback", module: "client_api/v1", controller: "feedback_reports", as: "client_api_v1_feedback", defaults: {format: :json} do
    get "preview", action: :preview, as: :preview
    get "reports", action: :index, as: :reports
    post "reports", action: :create
    post "reports/:id/withdraw", action: :withdraw, as: :withdraw
    delete "reports/:id", action: :destroy, as: :report
  end
  # Support Admin › Feedback triage (administrators only; 404 for everyone else).
  scope "supportadmin", module: :admin, as: :admin do
    get "feedback", to: "feedback_triage#index", as: :feedback_triage
    scope "feedback/:id", controller: "feedback_triage", as: :feedback_triage do
      post "triage", action: :triage, as: :triage
      post "validate", action: :validate, as: :validate
      post "reject", action: :reject, as: :reject
      post "resolve", action: :resolve, as: :resolve
    end
  end
end
