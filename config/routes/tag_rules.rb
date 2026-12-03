# Finance::TagRulesController's JSON routes (standing "always tag future X as Y" rules). Additive,
# own file: config/routes.rb and config/routes/categories.rb were both claimed by other sessions
# throughout this task's run, so this follows the same pattern config/routes/categories.rb /
# config/routes/accounts_redesign.rb already established — a separate routes file loaded after
# config/routes.rb by config/initializers/tag_rules_routes.rb, never editing the claimed files.
Rails.application.routes.draw do
  namespace :finance, path: "app" do
    resources :tag_rules, only: [:index, :create, :update, :destroy], defaults: {format: :json}
  end
end
