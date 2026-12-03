# Appends the AI Insight 2.0 card API routes (config/routes/ai_insight.rb) after the main
# config/routes.rb loads, same pattern as config/initializers/categories_routes.rb — config/routes.rb
# stays claimed by another session, so new routes live in a separate file instead of editing it directly.
Rails.application.routes_reloader.paths << Rails.root.join("config/routes/ai_insight.rb").to_s
