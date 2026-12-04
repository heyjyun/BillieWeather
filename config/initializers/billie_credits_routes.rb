# Billie Credits routes live in config/routes/billie_credits.rb and are drawn after config/routes.rb, so the
# feature does not edit the shared routes file (same pattern as reports_studio_routes.rb).
Rails.application.routes_reloader.paths << Rails.root.join("config/routes/billie_credits.rb").to_s
