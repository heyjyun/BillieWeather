# Appends the Categories page redesign's new routes (config/routes/categories.rb) after the main
# config/routes.rb loads, same pattern as config/initializers/tax_department.rb — config/routes.rb stays
# claimed by another session, so new routes live in a separate file instead of editing it directly.
Rails.application.routes_reloader.paths << Rails.root.join("config/routes/categories.rb").to_s
