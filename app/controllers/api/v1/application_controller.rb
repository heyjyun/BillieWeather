class Api::V1::ApplicationController < ActionController::API
  include Api::Controllers::Base
  # 404 for every /api/v1 action unless BILLIE_PLATFORM_OAUTH=enabled (config/initializers/doorkeeper.rb).
  include BilliePlatformOAuth::Gate

  # Bearer token only. Bullet Train's base (Api::Controllers::Base#current_user) differs in two ways that are
  # both wrong for this application:
  #
  #   - it fell back to the browser session cookie. This tree is ActionController::API, which verifies no CSRF
  #     token, so a form on another origin of the same site could change a signed-in person's account;
  #   - it took any token row it found, so a revoked or expired token kept working.
  #
  # A token must be live (`accessible?`: not revoked, not expired) and its account must be allowed to sign in.
  def current_user
    return @current_user if @current_user

    token = doorkeeper_token
    user = User.find_by(id: token.resource_owner_id) if token&.accessible?
    raise Api::Controllers::Base::NotAuthenticatedError unless user&.active_for_authentication?

    begin
      token.update(last_used_at: Time.zone.now)
    rescue ActiveRecord::StatementInvalid
      # Kept from Bullet Train: a read-only connection must not fail the request over this timestamp.
    end
    @current_user = user
  end
end
