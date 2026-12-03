# Appends Connect's own routes (config/routes/finance_connect.rb) after the main config/routes.rb,
# the same way config/initializers/budget_templates_routes.rb and config/initializers/categories_routes.rb
# already do for their own route files.
Rails.application.routes_reloader.paths << Rails.root.join("config/routes/finance_connect.rb").to_s
