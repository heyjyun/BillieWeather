# Login History (docs/operations/LOGIN_HISTORY.md).
#
# Successful website sign-ins: LoginEvents::Trackable wraps User#update_tracked_fields!, the method Devise's
# trackable hook calls once per real sign-in. Failed website sign-ins: Warden's before_failure hook. The app API
# records its own outcomes (ClientApi::V1::SessionsController). The admin page's routes are appended here, after
# config/routes.rb, so the feature stays in its own files.
Rails.application.config.to_prepare do
  User.prepend(LoginEvents::Trackable) unless User < LoginEvents::Trackable
end

Warden::Manager.before_failure do |env, options|
  LoginEvents::Recorder.web_failure(env, options)
rescue => error
  Rails.logger.warn("Login history failure hook skipped (#{error.class}).")
end

Rails.application.routes_reloader.paths << Rails.root.join("config/routes/login_history.rb").to_s
