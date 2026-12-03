# Billie Command Engine routes (docs/architecture/billie-command.md). Loaded by
# config/initializers/billie_command.rb after config/routes.rb, so the feature is self-contained.
Rails.application.routes.draw do
  scope "app/command/v1", module: "finance", controller: "billie_commands", as: "finance_billie_command", defaults: {format: :json} do
    post "interpret", action: :interpret
    get "registry", action: :registry
    post "undo", action: :undo
    post "requests/:request_id/contribution-quote", action: :contribution_quote, as: :contribution_quote
    get "requests/:request_id/feedback-preview", action: :feedback_preview, as: :feedback_preview
    get "executions/:id", action: :show, as: :execution
    post "executions/:id/clarify", action: :clarify, as: :clarify
    post "executions/:id/confirm", action: :confirm, as: :confirm
    post "executions/:id/cancel", action: :cancel, as: :cancel
    post "conversation/reset", action: :reset_conversation, as: :reset_conversation
  end
  # The person's own command shortcuts (aliases and defaults): list, confirm a suggestion, add, delete.
  scope "app/command/preferences", module: "finance", controller: "billie_command_preferences", as: "finance_billie_command_preferences" do
    get "/", action: :index
    post "/", action: :create
    patch ":id/confirm", action: :confirm, as: :confirm
    delete ":id", action: :destroy, as: :destroy
    delete "/", action: :reset, as: :reset
  end
  # Desktop and other signed-in clients (bearer token, ClientApi::V1::BaseController): the same protocol.
  # Interpretation only for local-first clients (their data lives on the device; execution stays local).
  scope "api/client/v1/commands", module: "client_api/v1", controller: "commands", as: "client_api_v1_commands", defaults: {format: :json} do
    get "registry", action: :registry
    post "interpret", action: :interpret
  end
  # Support Admin › Command Intelligence (administrators only; 404 for everyone else).
  scope "supportadmin", module: :admin, as: :admin do
    get "command-intelligence", to: "command_intelligence#index", as: :command_intelligence
    scope "command-intelligence", controller: "command_intelligence", as: :command_intelligence do
      get "rules/:id", action: :rule, as: :rule
      post "rules/:id/transition", action: :transition, as: :rule_transition
      post "rules/:id/rollback", action: :rollback, as: :rule_rollback
      post "evaluate", action: :evaluate, as: :evaluate
      post "learn", action: :learn, as: :learn
    end
  end
end
