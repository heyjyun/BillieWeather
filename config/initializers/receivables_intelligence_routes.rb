# Appends the Receivables Intelligence 2.0 closed-loop routes (config/routes/receivables_intelligence.rb)
# after the main config/routes.rb loads — same pattern as config/initializers/ai_insight_routes.rb.
Rails.application.routes_reloader.paths << Rails.root.join("config/routes/receivables_intelligence.rb").to_s
