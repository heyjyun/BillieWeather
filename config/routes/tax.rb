# Tax Department routes (docs/architecture/tax-department.md). Kept in their own file and appended to the
# application's routes by config/initializers/tax_department.rb, so the shared config/routes.rb is untouched.
# Tax Preparation keeps its original URL (/app/tax, `resource :tax_preparation` in config/routes.rb).
Rails.application.routes.draw do
  namespace :finance, path: "app" do
    scope "tax" do
      get "overview", to: "tax_overview#show", as: :tax_overview
      post "payments", to: "tax_overview#create_payment", as: :tax_payments
      delete "payments/:id", to: "tax_overview#destroy_payment", as: :tax_payment
      post "obligations", to: "tax_overview#create_obligation", as: :tax_obligations
      patch "obligations/:id", to: "tax_overview#update_obligation", as: :tax_obligation

      # Billie in the Tax Department: natural language to an answer or to an editable proposal (Tax::Assistant).
      post "ask", to: "tax_assistant#create", as: :tax_ask
      post "assistant/:id/confirm", to: "tax_assistant#confirm", as: :confirm_tax_assistant
      post "assistant/:id/dismiss", to: "tax_assistant#dismiss", as: :dismiss_tax_assistant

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

      # Tax Advisor: honest external directory links plus the person's own advisor contact list (Tax::Advisor).
      # No invitations, access grants, sharing or live directory search.
      get "advisor", to: "tax_advisor#show", as: :tax_advisor
      post "advisor/contacts", to: "tax_advisor#create_contact", as: :tax_advisor_contacts
      delete "advisor/contacts/:id", to: "tax_advisor#destroy_contact", as: :tax_advisor_contact

      # Tax Filing: readiness -> export (reuses tax_preparation#export) -> the person's own filing record.
      # BillieWeather never files, pays or transmits anything.
      get "filing", to: "tax_filing#show", as: :tax_filing
      post "filing/record", to: "tax_filing#record", as: :record_tax_filing
    end
  end

  # Apps (macOS/Windows): the Tax snapshot the native pages render and cache for offline use, the same
  # validated writes as the website, and Billie in Tax. Bearer token, JSON only.
  scope "api/client/v1", module: "client_api/v1", as: "client_api_v1", defaults: {format: :json} do
    get "tax", to: "tax#show", as: :tax
    patch "tax/facts", to: "tax#update_facts", as: :tax_facts
    patch "tax/mappings", to: "tax#map", as: :tax_mappings
    post "tax/scenarios", to: "tax#create_scenario", as: :tax_scenarios
    delete "tax/scenarios/:id", to: "tax#destroy_scenario", as: :tax_scenario
    post "tax/assistant", to: "tax_assistant#create", as: :tax_assistant
    post "tax/assistant/:id/confirm", to: "tax_assistant#confirm", as: :confirm_tax_assistant
  end
end
