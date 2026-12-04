# Billie Credits (docs/architecture/billie-credits-api.md). Every route exists only while
# BillieCredits::Feature.enabled? (BILLIE_FEATURE_BILLIE_CREDITS; 404 otherwise).
Rails.application.routes.draw do
  constraints(->(_request) { BillieCredits::Feature.enabled? }) do
    # Web JSON: the signed-in owner's own wallet.
    namespace :finance, path: "app" do
      scope "credits", controller: :billie_credits, defaults: {format: :json}, as: :billie_credits do
        get "/", action: :summary, as: :summary
        get "grants", action: :grants, as: :grants
        get "entries", action: :entries, as: :entries
        get "rewards", action: :rewards, as: :rewards
        get "reservations", action: :reservations, as: :reservations
      end
    end

    # Apps (bearer token): the token owner's own wallet.
    scope "api/client/v1/credits", module: "client_api/v1", controller: :billie_credits, as: :client_api_v1_billie_credits, defaults: {format: :json} do
      get "/", action: :summary, as: :summary
      get "grants", action: :grants, as: :grants
      get "entries", action: :entries, as: :entries
      get "rewards", action: :rewards, as: :rewards
      get "reservations", action: :reservations, as: :reservations
    end

    # Developer-only administration (Admin::BaseController: 404 for everyone else).
    scope "supportadmin/credits", module: :admin, controller: :billie_credits, as: :admin_billie_credits do
      get "/", action: :index, as: ""
      post "claims/:id/validate", action: :validate, as: :validate
      post "claims/:id/reject", action: :reject, as: :reject
      post "claims/:id/reverse", action: :reverse, as: :reverse
      post "adjustments", action: :adjust, as: :adjust
      get "reconciliation", action: :reconcile, as: :reconcile, defaults: {format: :json}
      get "analytics", action: :analytics, as: :analytics, defaults: {format: :json}
      get "policies", action: :policies, as: :policies
      post "policies/:kind", action: :save_policy, as: :save_policy, constraints: {kind: /rewards|ledger|pricing/}
    end
  end
end
