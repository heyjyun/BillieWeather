# AI Insight 2.0 card API (docs/architecture/ai-insight-2-contract.md). config/routes.rb stays
# claimed by another session, so these routes live in a separate file — same pattern as
# config/routes/categories.rb. Loaded by config/initializers/ai_insight_routes.rb.
Rails.application.routes.draw do
  namespace :finance, path: "app" do
    scope controller: :insight_cards, defaults: {format: :json} do
      get "insights/cards", action: :index, as: :insight_cards
      get "insights/cards/:id", action: :show, as: :insight_card
      post "insights/cards/:id/events", action: :create_event, as: :insight_card_events
      put "insights/cards/:id/rating", action: :update_rating, as: :insight_card_rating
      delete "insights/cards/:id/rating", action: :destroy_rating, as: :insight_card_destroy_rating
      post "insights/cards/:id/propose_action", action: :propose_action, as: :insight_card_propose_action
      post "insights/cards/:id/confirm_action", action: :confirm_action, as: :insight_card_confirm_action
    end
    scope controller: :insight_learning, defaults: {format: :json} do
      get "insights/learning", action: :show, as: :insight_learning
      post "insights/learning/candidates/reject", action: :reject_candidate, as: :insight_learning_reject_candidate
    end
  end

  # Declared before the insight_cards scope below: its bare ":id" route would otherwise match
  # "/api/client/v1/insights/learning" too (as insight_cards#show with id="learning"), since Rails
  # routes match in declaration order.
  scope "api/client/v1/insights/learning", module: "client_api/v1", controller: "insight_learning", as: "client_api_v1_insight_learning", defaults: {format: :json} do
    get "/", action: :show
    post "candidates/reject", action: :reject_candidate, as: :reject_candidate
  end

  # AI Insight 2.0 §7: declared before the ":id" route below (digits-only constraint keeps them from
  # colliding anyway, but kept first for the same reason as the "learning" route above).
  scope "api/client/v1/insights", module: "client_api/v1", controller: "insight_suggestion", as: "client_api_v1_insight_suggestion", defaults: {format: :json} do
    get "suggestion", action: :show
  end

  scope "api/client/v1/insights", module: "client_api/v1", controller: "insight_cards", as: "client_api_v1_insight_cards", defaults: {format: :json} do
    get "/", action: :index
    get ":id", action: :show, as: :show, constraints: {id: /\d+/}
    post ":id/events", action: :create_event, as: :events, constraints: {id: /\d+/}
    put ":id/rating", action: :update_rating, as: :rating, constraints: {id: /\d+/}
    delete ":id/rating", action: :destroy_rating, as: :destroy_rating, constraints: {id: /\d+/}
    post ":id/propose_action", action: :propose_action, as: :propose_action, constraints: {id: /\d+/}
    post ":id/confirm_action", action: :confirm_action, as: :confirm_action, constraints: {id: /\d+/}
  end
end
