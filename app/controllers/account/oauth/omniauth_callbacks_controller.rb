class Account::Oauth::OmniauthCallbacksController < Devise::OmniauthCallbacksController
  include Account::Oauth::OmniauthCallbacks::ControllerBase
  include GoogleSignInCompletion

  # TODO Allow packages like `bullet_train-integrations-stripe` to register these automatically.
  def stripe_connect
    callback("Stripe", team_id_from_env)
  end

  # Branching shared with the One Tap endpoint lives in GoogleSignInCompletion.
  def google_oauth2
    complete_google_sign_in(request.env["omniauth.auth"])
  end

  def failure
    strategy = request.env["omniauth.error.strategy"]
    return super unless strategy&.name.to_s == "google_oauth2" || request.path.include?("/google_oauth2")

    session.delete(:pending_google_identity)
    session.delete(:pending_google_signup)
    redirect_to new_user_session_path, alert: t("billie.auth.google_incomplete")
  end

  # 🚅 super scaffolding will insert new oauth providers above this line.
end
