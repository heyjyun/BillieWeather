# Recovers login history that happened before LoginEvents::Recorder existed (docs/operations/LOGIN_HISTORY.md).
#
# Evidence, strongest first; nothing is estimated or invented, and a value the evidence does not hold stays NULL:
#   1. user_sessions: every sign-in since the session table existed created one row (who, website or app, the exact
#      time). Ended rows are kept 90 days, so this is complete for that window but has no IP or browser.
#   2. Production request logs (exported by ops/login-history/export_cloud_logging.py): Rails' "Started ... for
#      <client IP>" / "Processing by" / "Completed" lines and Cloud Run's request log (User-Agent). A session row is
#      joined to a request only when exactly one sign-in request was in flight at that instant; otherwise the
#      event keeps its time and leaves the IP and device empty.
#   3. users.current/last_sign_in_at and _ip (Devise trackable): used for a sign-in whose session row is gone.
#
# Failed attempts from before the recorder cannot be attributed: the logs filter the submitted address, so they
# are counted in the report and not imported. Idempotent: user_sessions.id and request_id are unique keys, and a
# Devise-only event is skipped when any event of that user lies within TOLERANCE.
module LoginEvents
  class Recovery
    TOLERANCE = 3.seconds
    IN_FLIGHT_SLACK = 0.05
    SIGN_IN_ACTIONS = {
      "SessionsController#create" => "password",
      "SessionsController#verify_two_factor" => "password_two_factor",
      "Account::Oauth::OmniauthCallbacksController#google_oauth2" => "google",
      "Account::Oauth::GoogleOneTapController#create" => "google_one_tap",
      "GoogleRegionsController#create" => "google_sign_up",
      "PasswordsController#update" => "password_reset",
      "RegistrationsController#create" => "registration",
      "EmailVerificationsController#show" => "email_verification",
      "DemoController#create" => "demo",
      "DemoStudio::WorkspacesController#open" => "demo_studio_workspace",
      "DemoStudio::SessionsController#return_to_studio" => "demo_studio_return",
      "ClientApi::V1::SessionsController#create" => "app_password",
      "ClientApi::V1::SessionsController#google" => "app_google"
    }.freeze
    FAILED_SIGN_IN = {"SessionsController#create" => [401, 422], "SessionsController#verify_two_factor" => [422],
                      "ClientApi::V1::SessionsController#create" => [401, 403], "ClientApi::V1::SessionsController#google" => [401, 403]}.freeze

    Request = Data.define(:request_id, :started_at, :completed_at, :action, :status, :ip, :path, :user_agent)

    attr_reader :report

    # evidence: the parsed JSON of export_cloud_logging.py ({"requests" => [...]}), or nil for database evidence only.
    def initialize(evidence: nil, now: Time.current)
      @report = Hash.new(0)
      @now = now
      @requests = Array(evidence&.fetch("requests", nil)).map { |row| build_request(row) }.compact.sort_by(&:started_at)
    end

    # dry_run: report what would be written without writing.
    def call(dry_run: true)
      rows = from_sessions + from_devise
      rows.select! { |row| row[:occurred_at] > @now - Retention.history_period }
      report[:events_to_import] = rows.size
      report[:with_ip] = rows.count { |row| row[:ip_address] }
      report[:unattributable_failed_attempts_in_logs] = @requests.count { |r| FAILED_SIGN_IN.fetch(r.action, []).include?(r.status) }
      report[:log_requests] = @requests.size
      unless dry_run || rows.empty?
        LoginEvent.transaction { report[:imported] = LoginEvent.insert_all(rows, returning: [:id]).length }
      end
      report
    end

    private

    def from_sessions
      known = LoginEvent.where.not(user_session_id: nil).pluck(:user_session_id).to_set
      used = LoginEvent.where.not(request_id: nil).pluck(:request_id).to_set
      emails = User.pluck(:id, :email).to_h
      UserSession.order(:created_at).filter_map do |session|
        if known.include?(session.id)
          report[:sessions_already_recorded] += 1
          next
        end
        request = match(session, used)
        report[request ? :sessions_matched_to_logs : :sessions_without_log_match] += 1
        used << request.request_id if request
        agent = request && UserAgent.parse(request.user_agent, path: request.path)
        default_method = (session.kind == "app") ? "app_session" : "web_session"
        row(user_id: session.user_id, email: emails[session.user_id], occurred_at: session.created_at,
          ip_address: request&.ip, authentication_method: (request && SIGN_IN_ACTIONS[request.action]) || default_method,
          device_type: agent&.device_type, operating_system: agent&.operating_system, browser: agent&.browser,
          client_platform: agent&.client_platform || ((session.kind == "web") ? "web" : "unknown"),
          user_session_id: session.id, request_id: request&.request_id,
          source_detail: request ? "user_sessions + production request log" : "user_sessions")
      end
    end

    # Devise keeps the time and IP of the current and previous sign-in. Only a sign-in that no event covers is added.
    def from_devise
      taken = LoginEvent.where.not(user_id: nil).pluck(:user_id, :occurred_at)
      planned = []
      User.where(platform_agent_of_id: nil).find_each.flat_map do |user|
        [[user.current_sign_in_at, user.current_sign_in_ip], [user.last_sign_in_at, user.last_sign_in_ip]].filter_map do |at, ip|
          next unless at
          covered = (taken + planned).any? { |id, time| id == user.id && (time - at).abs <= TOLERANCE } ||
            UserSession.where(user_id: user.id, created_at: (at - TOLERANCE)..(at + TOLERANCE)).exists?
          next if covered
          planned << [user.id, at]
          report[:devise_only_sign_ins] += 1
          row(user_id: user.id, email: user.email, occurred_at: at, ip_address: ip&.to_s, authentication_method: "web_session",
            client_platform: "web", source_detail: "users.current/last_sign_in (Devise trackable)")
        end
      end
    end

    # The one sign-in request that was in flight when the session row was written, or nil when there is none or
    # more than one.
    def match(session, used)
      at = session.created_at.to_f
      candidates = @requests.select do |r|
        next false if used.include?(r.request_id)
        finished = (r.completed_at || r.started_at + 15).to_f
        r.started_at.to_f <= at + IN_FLIGHT_SLACK && finished >= at - IN_FLIGHT_SLACK
      end
      app = session.kind == "app"
      signing_in = candidates.select { |r| SIGN_IN_ACTIONS.key?(r.action) && r.action.start_with?("ClientApi::") == app }
      pool = signing_in.any? ? signing_in : candidates
      report[:ambiguous_log_matches] += 1 if pool.size > 1
      pool.first if pool.size == 1
    end

    def row(**attributes)
      {email: nil, ip_address: nil, device_type: nil, operating_system: nil, browser: nil, user_session_id: nil,
       request_id: nil, status: "success", failure_reason: nil, source: "recovered", created_at: @now}.merge(attributes)
        .tap { |r| r[:email] = r[:email].to_s.downcase.presence }
    end

    def build_request(row)
      started = Time.iso8601(row.fetch("started_at"))
      Request.new(request_id: row.fetch("request_id").to_s[0, 64], started_at: started,
        completed_at: row["completed_at"] && Time.iso8601(row["completed_at"]), action: row["action"].to_s,
        status: row["status"]&.to_i, ip: valid_ip(row["ip"]), path: row["path"].to_s, user_agent: row["user_agent"])
    rescue KeyError, ArgumentError, TypeError
      report[:malformed_log_requests] += 1
      nil
    end

    def valid_ip(value)
      IPAddr.new(value.to_s).to_s
    rescue ArgumentError
      nil
    end
  end
end
