# Categories page redesign — new JSON endpoints only (docs: Categories redesign spec). The existing
# `resources :categories` and `lists/:list` (tags) routes stay in config/routes.rb untouched; this file
# only adds what the React bundle (clients/universal/web/categories.tsx) needs and the old server-rendered
# page did not: a filtered transaction list for the donut/bar/tags views and drill-down, a manual review
# queue (distinct from the AI "Categorize with AI" flow), a preview-before-apply AI flow, and tag CRUD +
# bulk-apply (Finance::DimensionsController only renders HTML redirects, so it is left alone).
# Loaded by config/initializers/categories_routes.rb after config/routes.rb, same pattern as
# config/routes/tax.rb / config/initializers/tax_department.rb. config/routes.rb itself stays claimed by
# another session and is not edited here.
Rails.application.routes.draw do
  namespace :finance, path: "app" do
    scope controller: :categories, defaults: {format: :json} do
      get "categories/transactions", action: :transactions, as: :categories_transactions
      get "categories/review", action: :review_queue, as: :categories_review
      post "categories/review/:id/accept", action: :accept_review, as: :accept_categories_review
      post "categories/review/:id/feedback", action: :review_feedback, as: :categories_review_feedback
      post "categories/ai_preview", action: :ai_preview, as: :categories_ai_preview
      post "categories/ai_apply", action: :ai_apply, as: :categories_ai_apply
      get "categories/tags", action: :tags_index, as: :categories_tags_list
      post "categories/tags", action: :create_tag, as: :categories_create_tag
      patch "categories/tags/:id", action: :rename_tag, as: :categories_rename_tag
      delete "categories/tags/:id", action: :destroy_tag, as: :categories_destroy_tag
      post "categories/tags/:id/apply", action: :apply_tag, as: :categories_apply_tag
    end
  end
end
