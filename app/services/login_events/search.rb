# The Login History page's filters, shared by the page and its CSV export so both always show the same rows.
module LoginEvents
  class Search
    ZONES = {"chicago" => "America/Chicago", "utc" => "UTC"}.freeze
    KEYS = %w[user from to ip platform status source tz].freeze

    attr_reader :filters, :errors

    def initialize(params)
      raw = params.respond_to?(:permit) ? params.permit(*KEYS).to_h : params.to_h.slice(*KEYS)
      @filters = raw.transform_values { |v| v.to_s.strip[0, 100] }.reject { |_, v| v.empty? }
      @filters["tz"] = "chicago" unless ZONES.key?(@filters["tz"])
      @errors = []
    end

    def zone_key = filters["tz"]
    def zone = ActiveSupport::TimeZone[ZONES.fetch(zone_key)]

    # Filters that narrow the rows (for the audit record and the "filtered" notice); the time zone only changes display.
    def narrowing = filters.except("tz")

    def scope
      relation = LoginEvent.all
      if (user = filters["user"])
        relation = user.match?(/\A\d+\z/) ? relation.where(user_id: user.to_i) :
          relation.where("login_events.email ILIKE ?", "%#{LoginEvent.sanitize_sql_like(user.downcase)}%")
      end
      from = date("from")
      to = date("to")
      relation = relation.where(occurred_at: zone.local(from.year, from.month, from.day)..) if from
      relation = relation.where(occurred_at: ...zone.local(to.year, to.month, to.day) + 1.day) if to
      if (ip = filters["ip"])
        begin
          network = IPAddr.new(ip)
          relation = relation.where("login_events.ip_address <<= ?::inet", "#{network}/#{network.prefix}")
        rescue ArgumentError
          errors << "IP address must be an IPv4 or IPv6 address or CIDR range (for example 2601:240::/32)."
          relation = relation.none
        end
      end
      if (platform = filters["platform"])
        relation = LoginEvent::PLATFORMS.include?(platform) ? relation.where(client_platform: platform) : relation.none
      end
      if (status = filters["status"])
        relation = LoginEvent::STATUSES.include?(status) ? relation.where(status: status) : relation.none
      end
      if (source = filters["source"])
        relation = LoginEvent::SOURCES.include?(source) ? relation.where(source: source) : relation.none
      end
      relation.newest_first
    end

    private

    def date(key)
      value = filters[key]
      return unless value
      Date.iso8601(value)
    rescue Date::Error
      errors << "#{(key == "from") ? "From" : "To"} date must be YYYY-MM-DD."
      nil
    end
  end
end
