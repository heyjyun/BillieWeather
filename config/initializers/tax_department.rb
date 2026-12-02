# Tax Department routes live in config/routes/tax.rb (docs/architecture/tax-department.md) and are appended to the
# application's route files here, so the feature does not edit the shared config/routes.rb. Drawn after it.
Rails.application.routes_reloader.paths << Rails.root.join("config/routes/tax.rb").to_s
