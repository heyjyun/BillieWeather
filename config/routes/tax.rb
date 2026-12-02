# Tax Department routes (docs/architecture/tax-department.md). Kept in their own file and appended to the
# application's routes by config/initializers/tax_department.rb, so the shared config/routes.rb is untouched.
# Tax Preparation keeps its original URL (/app/tax, `resource :tax_preparation` in config/routes.rb).
Rails.application.routes.draw do
  namespace :finance, path: "app" do
    scope "tax" do
      get "overview", to: "tax_overview#show", as: :tax_overview
      post "ask", to: "tax_overview#ask", as: :tax_ask
      post "payments", to: "tax_overview#create_payment", as: :tax_payments
      delete "payments/:id", to: "tax_overview#destroy_payment", as: :tax_payment
      post "obligations", to: "tax_overview#create_obligation", as: :tax_obligations
      patch "obligations/:id", to: "tax_overview#update_obligation", as: :tax_obligation

      get "profile", to: "tax_profile#show", as: :tax_profile
      patch "profile/facts", to: "tax_profile#update_facts", as: :tax_profile_facts
      post "profile/subjects", to: "tax_profile#create_subject", as: :tax_subjects
      post "profile/proposals/:id/apply", to: "tax_profile#apply_proposal", as: :apply_tax_proposal
      post "profile/proposals/:id/dismiss", to: "tax_profile#dismiss_proposal", as: :dismiss_tax_proposal

      get "planning", to: "tax_planning#show", as: :tax_planning
      post "planning/scenarios", to: "tax_planning#create_scenario", as: :tax_scenarios
      delete "planning/scenarios/:id", to: "tax_planning#destroy_scenario", as: :tax_scenario

      get "preparation", to: redirect { |_params, request| "/app/tax#{"?#{request.query_string}" if request.query_string.present?}" }, as: :tax_preparation_alias
      patch "mappings", to: "tax_preparation#map", as: :tax_mappings
      delete "mappings/:transaction_id", to: "tax_preparation#unmap", as: :tax_mapping
      patch "documents", to: "tax_preparation#update_document", as: :tax_documents
      get "export", to: "tax_preparation#export", as: :tax_export

      get "advisor", to: "tax_advisor#show", as: :tax_advisor
      post "advisor/advisors", to: "tax_advisor#create_advisor", as: :tax_advisors
      delete "advisor/advisors/:id", to: "tax_advisor#destroy_advisor", as: :tax_advisor_entry
      post "advisor/grants", to: "tax_advisor#create_grant", as: :tax_grants
      post "advisor/grants/:id/revoke", to: "tax_advisor#revoke_grant", as: :revoke_tax_grant
      get "advisor/grants/:id/package", to: "tax_advisor#export_package", as: :tax_grant_package
      post "advisor/reviews", to: "tax_advisor#create_review", as: :tax_reviews
      patch "advisor/reviews/:id", to: "tax_advisor#update_review", as: :tax_review

      get "filing", to: "tax_filing#show", as: :tax_filing
      post "filing/records", to: "tax_filing#create_record", as: :tax_filing_records
      patch "filing/records/:id", to: "tax_filing#update_record", as: :tax_filing_record
    end
  end
end
