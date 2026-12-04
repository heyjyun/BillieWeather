# Receivables Intelligence 2.0 closed-loop routes (docs/architecture/receivables-risk.md): prediction
# feedback, payment-match review, and the payment-promise/collection-hold outcome actions, for both
# the website and the apps. config/routes.rb stays claimed by another session, so these routes live in
# a separate file — same pattern as config/routes/ai_insight.rb. Loaded by
# config/initializers/receivables_intelligence_routes.rb.
Rails.application.routes.draw do
  namespace :finance, path: "app" do
    constraints(->(_request) { Finance::Receivables.enabled? }) do
      resources :receivable_invoices, only: [] do
        member do
          post :promise
          post :promise_missed
          post :hold
          delete :hold, action: :release_hold, as: :release_hold
          # Collection Assistant action tracking (spec: "action tracking, outcome recording"):
          # records what the person actually did with a suggested action, never executes one.
          post :recommendation
        end
      end
      resources :receivable_prediction_feedbacks, only: :create
      resources :receivable_match_candidates, only: [] do
        member do
          post :confirm
          post :reject
          post :defer
          post :reverse
        end
      end
    end
  end

  constraints(->(_request) { Finance::Receivables.enabled? }) do
    scope "api/client/v1/finance/receivable_invoices", module: "client_api/v1", controller: "receivable_invoices",
      as: "client_api_v1_receivable_invoice", defaults: {format: :json} do
      post ":id/payment", action: :payment, as: :payment, constraints: {id: /\d+/}
      post ":id/write_off", action: :write_off, as: :write_off, constraints: {id: /\d+/}
      post ":id/promise", action: :promise, as: :promise, constraints: {id: /\d+/}
      post ":id/promise_missed", action: :promise_missed, as: :promise_missed, constraints: {id: /\d+/}
      post ":id/hold", action: :hold, as: :hold, constraints: {id: /\d+/}
      delete ":id/hold", action: :release_hold, as: :release_hold, constraints: {id: /\d+/}
    end

    scope "api/client/v1/finance/receivable_prediction_feedbacks", module: "client_api/v1", controller: "receivable_prediction_feedbacks",
      as: "client_api_v1_receivable_prediction_feedbacks", defaults: {format: :json} do
      post "/", action: :create
    end

    scope "api/client/v1/finance/receivable_match_candidates", module: "client_api/v1", controller: "receivable_match_candidates",
      as: "client_api_v1_receivable_match_candidate", defaults: {format: :json} do
      post ":id/confirm", action: :confirm, as: :confirm, constraints: {id: /\d+/}
      post ":id/reject", action: :reject, as: :reject, constraints: {id: /\d+/}
      post ":id/defer", action: :defer, as: :defer, constraints: {id: /\d+/}
      post ":id/reverse", action: :reverse, as: :reverse, constraints: {id: /\d+/}
    end
  end
end
