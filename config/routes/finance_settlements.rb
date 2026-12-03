Rails.application.routes.draw do
  scope "api/client/v1", module: "client_api/v1", defaults: {format: :json} do
    get "finance/settlements", to: "settlements#show"
    post "finance/settlements", to: "settlements#create"
  end
end
