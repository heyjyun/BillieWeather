Rails.application.routes.draw do
  namespace :finance, path: "app" do
    resources :tag_rules, only: [:index, :create, :update, :destroy], defaults: {format: :json}
    post "tag_rules/undo/:id", to: "tag_rules#undo", defaults: {format: :json}
  end

  scope "/api/client/v1/finance", module: "client_api/v1", defaults: {format: :json} do
    resources :tag_rules, path: "tag-rules", only: [:index, :create, :update, :destroy], as: :client_tag_rules
    post "tag-rules/undo/:id", to: "tag_rules#undo"
  end
end
