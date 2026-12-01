# Billie Command Engine routes live in config/routes/billie_command.rb and are appended to the
# application's route files here (same pattern as Demo Data Studio).
Rails.application.routes_reloader.paths << Rails.root.join("config/routes/billie_command.rb").to_s

# Command text, clarification answers, desktop entity names and previews describe someone's finances: keep them
# out of request and SQL bind logs (the filter list in filter_parameter_logging.rb already covers plan, token,
# amount, items, description, merchant, note and undo).
Rails.application.config.filter_parameters += [:input, :answers, :entities, :preference, :preview, :normalized]
