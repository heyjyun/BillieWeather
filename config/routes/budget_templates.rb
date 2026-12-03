Rails.application.routes.draw do
  namespace :finance, path: "app" do
    resources :budget_templates, only: [:index, :create, :update, :destroy] do
      get :draft, on: :member, defaults: {format: :json}
    end
  end
end
