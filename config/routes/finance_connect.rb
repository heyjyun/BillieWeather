# Connect (Financial Data Hub §8) routes. Kept in their own file and appended after config/routes.rb by
# config/initializers/finance_connect_routes.rb -- the same pattern config/routes/budget_templates.rb,
# config/routes/categories.rb and config/routes/demo_studio.rb already use -- so this workstream never
# needs to edit the shared, actively-changing config/routes.rb.
Rails.application.routes.draw do
  namespace :finance, path: "app" do
    resources :connections, only: [:index, :create], controller: "connections" do
      collection do
        get :search
        get :callback
      end
      member do
        post :disconnect
        post :reauthorize
      end
    end
  end
end
