# Appends the Support Admin AI Insight Metrics route (config/routes/ai_insight_metrics.rb) after the
# main config/routes.rb loads, same pattern as config/initializers/ai_insight_routes.rb.
Rails.application.routes_reloader.paths << Rails.root.join("config/routes/ai_insight_metrics.rb").to_s
