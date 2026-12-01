module Ai
  # Internal AI usage reporting for administrators only (Support Admin › BillieWeather AI and
  # `bin/rails ai:usage:report`). Reads Ai::UsageEvent, the append-only meter every request writes (completed,
  # failed or refused), and never prompt or answer text. Ordinary people see only their own usage in Settings.
  #
  # Feature comes from the event's task (chat = Ask Billie general, agent = Ask Billie with Financial Tools,
  # insights, categorize, ...). The meter has no platform column, so usage by client platform is not available.
  class UsageReport
    Row = Data.define(:key, :requests, :ok, :errors, :blocked, :input_tokens, :output_tokens, :estimated_cost_micros,
      :actual_cost_micros, :avg_ms)

    def initialize(since: 30.days.ago, now: Time.current, environment: nil)
      @since = since
      @now = now
      @environment = environment
    end

    attr_reader :since

    def scope
      events = UsageEvent.where(route: "managed").where(created_at: @since..@now).where.not(status: "reserved")
      @environment ? events.where(runtime_environment: @environment) : events
    end

    def totals = rows(scope, nil).first || empty
    def all_time = rows(UsageEvent.where(route: "managed").where.not(status: "reserved"), nil).first || empty
    def by_day = rows(scope, Arel.sql("to_char(date_trunc('day', ai_usage_events.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD')")).sort_by(&:key).reverse
    def by_model = rows(scope, Arel.sql("ai_usage_events.provider || ' / ' || COALESCE(ai_usage_events.model, '?')"))
    def by_feature = rows(scope, Arel.sql("ai_usage_events.task"))

    def errors_by_code
      scope.where(status: %w[error blocked]).group(:status, :error_code).count
        .map { |(status, code), count| {status: status, code: code.presence || "unknown", count: count} }.sort_by { |row| -row[:count] }
    end

    # Per person, with the tenant (team) they belong to. Ordered by requests.
    def by_user(limit: 50)
      rows = rows(scope, Arel.sql("ai_usage_events.user_id::text")).sort_by { |row| -row.requests }.first(limit)
      users = User.where(id: rows.map { |row| row.key.to_i }).index_by(&:id)
      rows.map do |row|
        user = users[row.key.to_i]
        {user_id: row.key.to_i, email: user&.email, team_id: (user.current_team&.id if user.respond_to?(:current_team)), row: row}
      end
    end

    def as_json(*)
      {since: @since.utc.iso8601, until: @now.utc.iso8601, environment: @environment, totals: totals.to_h, all_time: all_time.to_h,
       by_day: by_day.map(&:to_h), by_model: by_model.map(&:to_h), by_feature: by_feature.map(&:to_h), errors: errors_by_code,
       by_user: by_user.map { |entry| entry.except(:row).merge(entry[:row].to_h.except(:key)) },
       open_access_until: AccessPolicy.open_until&.utc&.iso8601, open_access_active: AccessPolicy.open?(@now)}
    end

    private

    def empty = Row.new(key: nil, requests: 0, ok: 0, errors: 0, blocked: 0, input_tokens: 0, output_tokens: 0,
      estimated_cost_micros: 0, actual_cost_micros: 0, avg_ms: nil)

    COLUMNS = [
      "COUNT(*)",
      "COUNT(*) FILTER (WHERE status = 'ok')",
      "COUNT(*) FILTER (WHERE status = 'error')",
      "COUNT(*) FILTER (WHERE status = 'blocked')",
      "COALESCE(SUM(input_tokens), 0)",
      "COALESCE(SUM(output_tokens), 0)",
      "COALESCE(SUM(COALESCE(accounted_cost_micros, cost_micros)), 0)",
      "COALESCE(SUM(actual_cost_micros), 0)",
      "ROUND(AVG(duration_ms))"
    ].map { |sql| Arel.sql(sql) }.freeze

    def rows(events, key)
      if key
        events.group(key).pluck(key, *COLUMNS).map { |values| Row.new(*values.map { |v| v.is_a?(BigDecimal) ? v.to_i : v }) }
      else
        [Row.new(nil, *events.pick(*COLUMNS).map { |v| v.is_a?(BigDecimal) ? v.to_i : v })]
      end
    end
  end
end
