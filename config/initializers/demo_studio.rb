# Demo Data Studio routes live in their own file (config/routes/demo_studio.rb) and are appended to the
# application's route files here, so the feature is self-contained. They are drawn after config/routes.rb.
Rails.application.routes_reloader.paths << Rails.root.join("config/routes/demo_studio.rb").to_s

# A Demo workspace's synthetic data owner sees its dataset as of the workspace's as_of (DemoStudio::Clock).
Rails.application.config.to_prepare do
  User.prepend(DemoStudio::Clock::UserToday) unless User < DemoStudio::Clock::UserToday
end
