# Fixed Assets (docs/architecture/fixed-assets.md). Kept in its own file and loaded after config/routes.rb
# (config/application.rb adds it to the route paths), so it can be added without editing the shared routes
# file while another session holds it. Every route is under /app, like the rest of the finance pages.
Rails.application.routes.draw do
  namespace :finance, path: "app" do
    post "fixed-assets/categories", to: "fixed_asset_records#create_category", as: :fixed_asset_categories
    delete "fixed-assets/categories/:id", to: "fixed_asset_records#destroy_category", as: :fixed_asset_category
    post "fixed-assets/draft", to: "fixed_assets#draft", as: :fixed_asset_draft
    post "fixed-assets/insight", to: "fixed_assets#portfolio_insight", as: :fixed_assets_insight
    post "fixed-assets/billie", to: "fixed_assets#billie", as: :fixed_assets_billie
    post "fixed-assets/billie/execute", to: "fixed_assets#execute", as: :fixed_assets_billie_execute
    post "fixed-assets/billie/undo", to: "fixed_assets#undo_billie", as: :fixed_assets_billie_undo
    post "fixed-assets/estimate", to: "fixed_assets#estimate", as: :fixed_assets_estimate
    patch "fixed-assets/display", to: "fixed_assets#display_options", as: :fixed_assets_display
    get "fixed-assets/register", to: "fixed_assets#register", as: :fixed_assets_register
    # Financing Engine (modal on Fixed Assets and other pages; full page without JavaScript).
    get "financing", to: "financing#show", as: :financing
    post "financing/calculate", to: "financing#calculate", as: :financing_calculate
    post "financing/scenarios", to: "financing#create_scenario", as: :financing_scenarios
    delete "financing/scenarios/:id", to: "financing#destroy_scenario", as: :financing_scenario
    patch "financing/loans/:account_id/terms", to: "financing#update_terms", as: :financing_loan_terms
    # Repayments (principal / interest split) and the loan's recurring payment (docs/handoff/fixed-assets/REPAYMENTS.md).
    post "financing/loans/:account_id/repayments", to: "financing#create_repayment", as: :financing_loan_repayments
    post "financing/loans/:account_id/repayments/split", to: "financing#split_repayment", as: :financing_loan_repayment_split
    post "financing/loans/:account_id/repayments/:event_id/undo", to: "financing#undo_repayment", as: :financing_loan_repayment_undo
    post "financing/loans/:account_id/repayments/:event_id/reconcile", to: "financing#reconcile_repayment", as: :financing_loan_repayment_reconcile
    post "financing/loans/:account_id/repayments/:event_id/allocate", to: "financing#allocate_pending", as: :financing_loan_repayment_allocate
    post "financing/loans/:account_id/repayments/:event_id/confirm", to: "financing#confirm_repayment", as: :financing_loan_repayment_confirm
    post "financing/loans/:account_id/recurring", to: "financing#create_recurring", as: :financing_loan_recurring
    patch "financing/loans/:account_id/servicing", to: "financing#update_servicing", as: :financing_loan_servicing
    post "financing/loans/:account_id/servicing/rates", to: "financing#update_rate", as: :financing_loan_servicing_rates
    post "financing/loans/:account_id/servicing/:event_id/undo", to: "financing#undo_servicing", as: :financing_loan_servicing_undo
    resources :fixed_assets, path: "fixed-assets" do
      member do
        patch :archive
        patch :unarchive
        patch :dispose
        patch :reinstate
        post :insight
        patch :financing
        patch :display
        post :estimate, action: :estimate_asset, as: :estimate
        post :documents, action: :attach, as: :attach_documents
        get "documents/:document_id", action: :document, as: :document
        delete "documents/:document_id", action: :detach, as: :detach_document
      end
    end
    scope "fixed-assets/:fixed_asset_id", controller: :fixed_asset_records, as: :fixed_asset do
      post "valuations", action: :create_valuation, as: :valuations
      delete "valuations/:id", action: :destroy_valuation, as: :valuation
      post "valuations/:id/use", action: :use_valuation, as: :use_valuation
      post "valuations/:id/dismiss", action: :dismiss_valuation, as: :dismiss_valuation
      post "valuations/:id/correct", action: :correct_valuation, as: :correct_valuation
      patch "valuation-settings", action: :update_valuation_settings, as: :valuation_settings
      post "valuation-reviewed", action: :mark_reviewed, as: :valuation_reviewed
      # Units-of-production usage (preview → confirm → audit → one-shot undo).
      post "usage/preview", action: :preview_usage, as: :usage_preview
      post "usage", action: :record_usage, as: :usage
      post "usage/undo", action: :undo_usage, as: :usage_undo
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
