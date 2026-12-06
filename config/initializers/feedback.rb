# Universal Feedback System (docs/architecture/universal-feedback.md).
# Routes live in config/routes/feedback.rb (config/routes.rb is shared by many sessions).
Rails.application.routes_reloader.paths << Rails.root.join("config/routes/feedback.rb").to_s

# Deleting an account erases its reports through Rails (not only the database cascade) so attachments are purged
# and tombstones are written for learning consumers. Declared here so app/models/user.rb stays untouched.
Rails.application.config.to_prepare do
  unless User.reflect_on_association(:feedback_reports)
    User.has_many :feedback_reports, class_name: "Feedback::Report", dependent: :destroy
  end
end
