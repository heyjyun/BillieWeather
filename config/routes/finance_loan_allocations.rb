Rails.application.routes.draw do
  scope "api/client/v1", module: "client_api/v1", defaults: {format: :json} do
    get "finance/loan-allocations", to: "loan_allocations#show"
    post "finance/loan-allocations", to: "loan_allocations#create"
  end
end
