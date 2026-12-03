Rails.application.routes.draw do
  namespace :finance, path: "app" do
    get "budget_templates/library", to: "budget_templates#library", as: :budget_template_library, defaults: {format: :json}
    get "budget_templates/system/:template_id/draft", to: "budget_templates#system_draft", as: :budget_template_system_draft,
      defaults: {format: :json}, constraints: {template_id: /[a-z0-9_]+/}
    resources :budget_templates, only: [:index, :show, :create, :update, :destroy] do
      get :draft, on: :member, defaults: {format: :json}
      post :duplicate, on: :member, defaults: {format: :json}
    end
  end
end
