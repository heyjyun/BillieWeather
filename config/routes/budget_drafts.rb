Rails.application.routes.draw do
  namespace :finance, path: "app" do
    # Whole-plan budget drafts (Finance::BudgetDrafts): propose → revise → confirm/reject/cancel → undo.
    resources :budget_drafts, only: [:index, :show, :destroy], defaults: {format: :json} do
      collection do
        post :proposal
        post :revise
        post :confirm
        post :reject
        post :cancel
        post :undo
      end
      post :activate, on: :member
    end
  end
end
