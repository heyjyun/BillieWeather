# Demo Data Studio routes live in their own file (config/routes/demo_studio.rb) and are appended to the
# application's route files here, so the feature is self-contained. They are drawn after config/routes.rb.
Rails.application.routes_reloader.paths << Rails.root.join("config/routes/demo_studio.rb").to_s
