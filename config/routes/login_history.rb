# Support Admin › Login History (docs/operations/LOGIN_HISTORY.md). Loaded by config/initializers/login_events.rb
# after config/routes.rb. Administrators only (Admin::BaseController); everyone else gets 404.
Rails.application.routes.draw do
  scope "supportadmin", module: :admin, as: :admin do
    get "login-history", to: "login_history#index", as: :login_history
    get "login-history/search", to: "login_history#search", as: :login_history_search
    get "login-history/users/:user_id/recent", to: "login_history#recent", as: :login_history_recent
    get "login-history/export", to: "login_history#export", as: :login_history_export, defaults: {format: :csv}
  end
end
