# Multi-Account 1.0 (docs/architecture/multi-account.md). Routes live in config/routes/multi_account.rb because
# config/routes.rb is shared by many sessions.
Rails.application.routes_reloader.paths << Rails.root.join("config/routes/multi_account.rb").to_s

# Every website sign-in writes its session through Warden's serializer: password, Google, One Tap, password reset,
# Demo Studio's return, and bypass_sign_in after a password change. Listing the account here, after the session
# secret exists, covers all of them. Loaded before user_sessions.rb, so BillieReplacePreviousSession wraps this.
module BillieRememberDeviceAccount
  def store(user, scope)
    result = super
    if scope.to_s == "user"
      session.delete("billie_adding_account")
      session.delete("billie_login_hint")
    end
    # Only real Rails requests carry the cookie jar's keys; a bare Rack env (tools, tests) is left alone.
    if scope.to_s == "user" && env["action_dispatch.key_generator"] && DeviceAccounts.listable?(user)
      secret = DeviceAccounts.warden_secret(session, scope)
      # "Remember me" ticked on this sign-in, or the browser came back through the remember-me cookie.
      remembered = ActiveModel::Type::Boolean.new.cast(user.try(:remember_me)) == true ||
        env["warden"]&.winning_strategy.is_a?(Devise::Strategies::Rememberable)
      DeviceAccounts.for(ActionDispatch::Request.new(env)).remember(user, secret, remembered: remembered) if secret
    end
    result
  end
end
Warden::SessionSerializer.prepend(BillieRememberDeviceAccount)

# Signing out (Devise's own sign-out, "sign out of current account") drops that session from the browser's list.
# The other listed accounts stay signed in.
Warden::Manager.before_logout do |_user, warden, options|
  next unless options[:scope].to_s == "user" && warden.env["action_dispatch.key_generator"]
  secret = DeviceAccounts.warden_secret(warden.session_serializer.session, :user)
  DeviceAccounts.for(ActionDispatch::Request.new(warden.env)).forget_secret(secret) if secret
end

# Defence in depth for pages left open in another tab after a switch (CSRF rotation is the main protection).
# public/billie.js sends X-Billie-Account, the tag of the session the page was rendered under, with every
# same-origin request that changes something. A different tag means the browser has switched accounts since:
# 409, nothing runs. Requests without the header (forms, other clients, the apps' bearer API) are unaffected.
module MultiAccountGuard
  extend ActiveSupport::Concern

  included do
    before_action :refuse_stale_account_request
    after_action :keep_concurrent_account_switch
  end

  private

  # With the cookie session store every response that loaded the session writes it back. A slow request that started
  # as account A and finishes after a switch to B would then quietly restore A. When this request did not change
  # the session, leave the browser's current cookie alone. (DemoStudio::DataContext does the same for workspaces.)
  def keep_concurrent_account_switch
    return unless session.loaded?
    return if session.key?("flash") || !flash.empty?
    key = request.session_options[:key] || Rails.application.config.session_options[:key]
    sent = request.cookie_jar.signed_or_encrypted[key]
    # Rails stores a newly generated CSRF token in the session only after the controller (commit_csrf_token), so
    # compare against the session as it will be written.
    current = session.to_hash
    pending = request.env[ActionController::RequestForgeryProtection::CSRF_TOKEN]
    current = current.merge("_csrf_token" => pending) if pending
    request.session_options[:skip] = true if sent.is_a?(Hash) && sent == current
  end

  def refuse_stale_account_request
    sent = request.headers["X-Billie-Account"]
    return if sent.nil? || request.get? || request.head?
    current = DeviceAccounts.tag_for(DeviceAccounts.warden_secret(session))
    return if current.present? && ActiveSupport::SecurityUtils.secure_compare(sent.to_s, current)
    response.headers["Cache-Control"] = "no-store"
    render json: {error: "account_changed"}, status: :conflict
  end
end

ActiveSupport.on_load(:action_controller_base) { include MultiAccountGuard }
