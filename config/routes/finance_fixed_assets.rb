# Fixed Assets (docs/architecture/fixed-assets.md). Kept in its own file and loaded after config/routes.rb
# (config/application.rb adds it to the route paths), so it can be added without editing the shared routes
# file while another session holds it. Every route is under /app, like the rest of the finance pages.
Rails.application.routes.draw do
  namespace :finance, path: "app" do
    post "fixed-assets/categories", to: "fixed_asset_records#create_category", as: :fixed_asset_categories
    delete "fixed-assets/categories/:id", to: "fixed_asset_records#destroy_category", as: :fixed_asset_category
    post "fixed-assets/draft", to: "fixed_assets#draft", as: :fixed_asset_draft
    post "fixed-assets/insight", to: "fixed_assets#portfolio_insight", as: :fixed_assets_insight
    resources :fixed_assets, path: "fixed-assets" do
      member do
        patch :archive
        patch :unarchive
        patch :dispose
        patch :reinstate
        post :insight
        post :documents, action: :attach, as: :attach_documents
        get "documents/:document_id", action: :document, as: :document
        delete "documents/:document_id", action: :detach, as: :detach_document
      end
    end
    scope "fixed-assets/:fixed_asset_id", controller: :fixed_asset_records, as: :fixed_asset do
      post "valuations", action: :create_valuation, as: :valuations
      delete "valuations/:id", action: :destroy_valuation, as: :valuation
      post "loans", action: :create_liability, as: :liabilities
      patch "loans/:id", action: :update_liability, as: :liability
      delete "loans/:id", action: :destroy_liability
      post "cash-flows", action: :create_cash_flow, as: :cash_flows
      patch "cash-flows/:id", action: :update_cash_flow, as: :cash_flow
      delete "cash-flows/:id", action: :destroy_cash_flow
      post "cash-flows/:id/schedule", action: :schedule_cash_flow, as: :schedule_cash_flow
      post "cash-flows/:id/done", action: :complete_cash_flow, as: :complete_cash_flow
      post "transactions", action: :create_transaction_link, as: :transaction_links
      delete "transactions/:id", action: :destroy_transaction_link, as: :transaction_link
    end
  end
end
