# Accounts & Assets redesign routes live in config/routes/accounts_redesign.rb and are appended to the
# application's route files here, so the feature does not need a claim on the shared config/routes.rb
# (docs/dual-mac convention already used by Tax, Demo Studio and Login History). Drawn after it.
Rails.application.routes_reloader.paths << Rails.root.join("config/routes/accounts_redesign.rb").to_s
