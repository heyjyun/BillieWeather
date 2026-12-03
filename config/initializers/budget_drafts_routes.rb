# Appends config/routes/budget_drafts.rb after config/routes.rb (a shared, claimed file), same pattern as
# config/initializers/tag_rules_routes.rb.
Rails.application.routes_reloader.paths << Rails.root.join("config/routes/budget_drafts.rb").to_s
