require "csv"

module Admin
  # `/supportadmin/login-history` (docs/operations/LOGIN_HISTORY.md): every recorded sign-in, newest first, with
  # filters, pagination and CSV export. Administrators only (BaseController answers 404 to everyone else), and
  # every view and export is itself recorded in login_history_access_events.
  class LoginHistoryController < BaseController
    PER_PAGE = 50
    SUMMARY_LIMIT = 200
    EXPORT_LIMIT = 100_000
    CSV_HEADERS = ["Event ID", "User Email", "User ID", "Login Date", "Login Time", "Time Zone", "UTC Timestamp",
      "IP Address", "Authentication Method", "Device Type", "Operating System", "Browser", "Platform", "Status",
      "Failure Reason", "Session ID", "Source", "Source Detail"].freeze

    def index
      @search = LoginEvents::Search.new(params)
      scope = @search.scope
      @total = scope.count
      @pages = [(@total + PER_PAGE - 1) / PER_PAGE, 1].max
      @page = params[:page].to_i.clamp(1, @pages)
      @events = scope.offset((@page - 1) * PER_PAGE).limit(PER_PAGE).to_a
      @summary = summary
      @oldest_live = LoginEvent.where(source: "live").minimum(:occurred_at)
      audit("view", @total)
    end

    def export
      @search = search = LoginEvents::Search.new(params)
      zone = search.zone
      events = search.scope.limit(EXPORT_LIMIT)
      count = events.count
      audit("export", count)
      body = CSV.generate do |csv|
        csv << CSV_HEADERS
        events.each do |event|
          local = event.occurred_at.in_time_zone(zone)
          csv << [event.event_uuid, event.email, event.user_id, local.strftime("%Y-%m-%d"), local.strftime("%H:%M:%S"),
            local.strftime("%Z"), event.occurred_at.utc.iso8601(3), event.ip_address&.to_s, event.method_label,
            event.device_type, event.operating_system, event.browser, event.platform_label, event.status.capitalize,
            event.failure_reason, event.user_session_id, event.source.capitalize, event.source_detail].map { |v| safe_cell(v) }
        end
      end
      response.headers["Cache-Control"] = "no-store, private"
      send_data body, type: "text/csv; charset=utf-8",
        filename: "billieweather-login-history-#{Time.current.utc.strftime("%Y%m%dT%H%M%SZ")}.csv"
    end

    private

    # Per account: Devise's cumulative website sign-in counter next to the events actually on record, so the gap
    # (sign-ins that happened before any history was kept and could not be recovered) is visible.
    def summary
      users = User.where(platform_agent_of_id: nil)
      if (filter = @search.filters["user"])
        users = filter.match?(/\A\d+\z/) ? users.where(id: filter.to_i) :
          users.where("users.email ILIKE ?", "%#{User.sanitize_sql_like(filter.downcase)}%")
      end
      stats = LoginEvent.where(user_id: users.select(:id)).group(:user_id).pluck(:user_id,
        Arel.sql("COUNT(*) FILTER (WHERE status = 'success' AND client_platform = 'web')"),
        Arel.sql("COUNT(*) FILTER (WHERE status = 'success' AND client_platform <> 'web')"),
        Arel.sql("COUNT(*) FILTER (WHERE status = 'failure')"),
        Arel.sql("COUNT(*) FILTER (WHERE source = 'recovered')"),
        Arel.sql("MIN(occurred_at)"), Arel.sql("MAX(occurred_at)")).to_h { |id, *rest| [id, rest] }
      users.where("users.sign_in_count > 0").or(users.where(id: stats.keys))
        .order(Arel.sql("users.current_sign_in_at DESC NULLS LAST"), :id).limit(SUMMARY_LIMIT)
        .pluck(:id, :email, :sign_in_count).map do |id, email, count|
          web, app, failed, recovered, first, last = stats.fetch(id, [0, 0, 0, 0, nil, nil])
          {id: id, email: email, sign_in_count: count, web: web, app: app, failed: failed, recovered: recovered,
           first: first, last: last, unavailable: [count - web, 0].max}
        end
    end

    def audit(action, count)
      LoginHistoryAccessEvent.create!(actor: current_user, actor_email: current_user.email, action: action,
        filters: @search.narrowing, result_count: count,
        ip_address: request.remote_ip, request_id: request.request_id.to_s[0, 64])
    end

    # Spreadsheet formula injection: a cell that starts with = + - @ (or a control character) is quoted as text.
    def safe_cell(value)
      text = value.to_s
      text.match?(/\A[=+\-@\t\r]/) ? "'#{text}" : value
    end
  end
end
