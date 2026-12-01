# Billie Command Engine routes (docs/architecture/billie-command.md). Loaded by
# config/initializers/billie_command.rb after config/routes.rb, so the feature is self-contained.
Rails.application.routes.draw do
  scope "app/command/v1", module: "finance", controller: "billie_commands", as: "finance_billie_command", defaults: {format: :json} do
    post "interpret", action: :interpret
    get "registry", action: :registry
    post "undo", action: :undo
    get "executions/:id", action: :show, as: :execution
    post "executions/:id/clarify", action: :clarify, as: :clarify
    post "executions/:id/confirm", action: :confirm, as: :confirm
    post "executions/:id/cancel", action: :cancel, as: :cancel
  end
  # Support Admin › Command Intelligence (administrators only; 404 for everyone else).
  scope "supportadmin", module: :admin, as: :admin do
    get "command-intelligence", to: "command_intelligence#index", as: :command_intelligence
  end
end
