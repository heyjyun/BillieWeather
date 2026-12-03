# Appends config/routes/tag_rules.rb after the main config/routes.rb loads — that file stays claimed
# by another session throughout this task's run, so new routes live in a separate file instead of
# editing it directly. Same pattern as config/initializers/categories_routes.rb / tax_department.rb.
Rails.application.routes_reloader.paths << Rails.root.join("config/routes/tag_rules.rb").to_s
