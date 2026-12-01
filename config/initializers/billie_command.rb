# Billie Command Engine routes live in config/routes/billie_command.rb and are appended to the
# application's route files here (same pattern as Demo Data Studio).
Rails.application.routes_reloader.paths << Rails.root.join("config/routes/billie_command.rb").to_s
