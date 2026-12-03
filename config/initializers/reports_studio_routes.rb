# Reports 2.0 routes live in config/routes/reports_studio.rb and are drawn after config/routes.rb, so the
# feature does not edit the shared routes file (same pattern as tax_department.rb / categories_routes.rb).
Rails.application.routes_reloader.paths << Rails.root.join("config/routes/reports_studio.rb").to_s
