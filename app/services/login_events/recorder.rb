# Writes LoginEvent rows for live sign-ins (docs/operations/LOGIN_HISTORY.md).
#
# Website: every successful sign-in goes through Devise's trackable hook (password, two-factor, Google, One Tap,
# remember-me, password reset, demo and Demo Data Studio switches), which calls User#update_tracked_fields!; the
# LoginEvents::Trackable override hands it to .web_success, so the history and sign_in_count count the same
# events. Failed website passwords arrive through Warden's before_failure hook (.web_failure); failed two-factor
# codes and the app API call .failure directly.
#
# Never raises: a history write must not stop a sign-in. One row per request (request_id is unique), so a
# retried write updates the row instead of adding another. The client IP is request.remote_ip: behind the
# Cloudflare Worker, BillieOriginGuard has already replaced REMOTE_ADDR with the Worker's verified client
# address and dropped every client-supplied forwarding header; elsewhere Rails' trusted-proxy rules apply.
module LoginEvents
  module Recorder
    WEB_ACTIONS = {
      "sessions#create" => "password",
      "sessions#verify_two_factor" => "password_two_factor",
      "account/oauth/omniauth_callbacks#google_oauth2" => "google",
      "account/oauth/google_one_tap#create" => "google_one_tap",
      "google_regions#create" => "google_sign_up",
      "passwords#update" => "password_reset",
      "registrations#create" => "registration",
      "email_verifications#show" => "email_verification",
      "demo#create" => "demo",
      "demo_studio/workspaces#open" => "demo_studio_workspace",
      "demo_studio/sessions#return_to_studio" => "demo_studio_return"
    }.freeze
    FAILURE_REASONS = {
      invalid: "invalid_credentials", not_found_in_database: "invalid_credentials", locked: "locked",
      unconfirmed: "unconfirmed", inactive: "inactive", last_attempt: "invalid_credentials", timeout: "timeout"
    }.freeze
    EMAIL_LIMIT = 254

    module_function

    def web_success(user, rack_request)
      request = ActionDispatch::Request.new(rack_request.env)
      warden = request.env["warden"]
      record(request: request, user: user, status: "success", method: web_method(request, warden),
        session_id: (UserWebSession.current(warden)&.id if warden))
    end

    # Warden's before_failure runs for every refused request (including a protected page without a session);
    # only the sign-in form's own POST is a failed sign-in.
    def web_failure(env, options)
      request = ActionDispatch::Request.new(env)
      return unless request.post? && action_key(request) == "sessions#create"
      email = request.params.dig("user", "email")
      reason = FAILURE_REASONS.fetch(options[:message]&.to_sym, options[:message].to_s.presence || "invalid_credentials")
      failure(request: request, email: email, method: "password", reason: reason)
    end

    def failure(request:, method:, reason:, user: nil, email: nil)
      email = normalize(email || user&.email)
      user ||= User.find_by(email: email, platform_agent_of_id: nil) if email
      record(request: request, user: user, email: email, status: "failure", method: method, failure_reason: reason.to_s[0, 40])
    end

    # A sign-in that Devise counted but the application then refused in the same request
    # (SessionsController#refuse_unavailable_two_factor).
    def refuse(request, reason)
      return unless request.request_id
      LoginEvent.transaction(requires_new: true) do
        LoginEvent.where(request_id: request.request_id, status: "success")
          .update_all(status: "failure", failure_reason: reason.to_s[0, 40], user_session_id: nil)
      end
    rescue => error
      Rails.logger.warn("Login history refusal not recorded (#{error.class}).")
    end

    def record(request:, user:, status:, method:, email: nil, failure_reason: nil, session_id: nil)
      agent = UserAgent.parse(request.user_agent, path: request.path)
      attributes = {
        user_id: user&.id, email: normalize(email || user&.email), occurred_at: Time.current,
        ip_address: ip(request.remote_ip), authentication_method: method, status: status,
        failure_reason: (failure_reason if status == "failure"), device_type: agent.device_type,
        operating_system: agent.operating_system, browser: agent.browser, client_platform: agent.client_platform,
        user_session_id: session_id, request_id: request.request_id.to_s[0, 64].presence, source: "live",
        created_at: Time.current
      }
      # A savepoint: a failed write must not abort a transaction the sign-in is part of.
      LoginEvent.transaction(requires_new: true) do
        if attributes[:request_id]
          LoginEvent.upsert(attributes, unique_by: :index_login_events_on_request_id, returning: false,
            update_only: %i[user_id email status failure_reason authentication_method user_session_id])
        else
          LoginEvent.insert(attributes, returning: false)
        end
      end
    rescue => error
      Rails.logger.warn("Login history event not recorded (#{error.class}).")
      nil
    end

    def web_method(request, warden)
      strategy = warden&.winning_strategy
      return "remember_me" if strategy.is_a?(Devise::Strategies::Rememberable)
      WEB_ACTIONS.fetch(action_key(request), "web_session")
    end

    def action_key(request)
      parameters = request.path_parameters
      "#{parameters[:controller]}##{parameters[:action]}"
    end

    def normalize(email)
      value = email.to_s.strip.downcase
      value.empty? ? nil : value[0, EMAIL_LIMIT]
    end

    # Link-local addresses (169.254.0.0/16, fe80::/10) are the hosting front end talking to the container, never a
    # client on the internet: such a request did not come through the edge Worker, so no client IP is known.
    LINK_LOCAL = [IPAddr.new("169.254.0.0/16"), IPAddr.new("fe80::/10")].freeze

    def ip(value)
      address = IPAddr.new(value.to_s)
      return nil if LINK_LOCAL.any? { |range| range.family == address.family && range.include?(address) }
      address.to_s
    rescue ArgumentError
      nil
    end
  end
end
