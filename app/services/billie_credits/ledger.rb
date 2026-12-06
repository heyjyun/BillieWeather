module BillieCredits
  # Pure projection for one wallet, used for reconciliation and scenario simulation.
  # The writer owns authorization and serializes immutable postings for each wallet.
  class Ledger
    class Invalid < StandardError; end
    SOURCES = %w[subscription purchased contribution referral promotional compensation].freeze
    MAX_UNITS = (2**53) - 1 # exact integer domain shared with JavaScript clients
    FIELDS = {
      "grant" => %w[source units], "reserve" => %w[grant units],
      "settle" => %w[reservation units], "release" => %w[reservation],
      "reverse_charge" => %w[settlement], "revoke_grant" => %w[grant]
    }.freeze

    def initialize
      @entries = {}
      @grants = {}
      @holds = {}
      @settlements = {}
    end

    # Return a separate projection only after every posting succeeds. A caller
    # specifies each grant allocation; the simulator does not select grant order.
    def project_batch(postings)
      raise Invalid, "expected a posting batch" unless postings.is_a?(Array)
      projection = dup
      postings.each { |event| projection.append(event) }
      projection
    end

    def initialize_copy(original)
      super
      @entries = @entries.dup # immutable posted JSON
      @grants = @grants.transform_values(&:dup)
      @holds = @holds.dup # records are replaced or deleted, never mutated
      @settlements = @settlements.dup
    end
    private :initialize_copy

    def append(input)
      # Freeze a detached JSON value so a caller cannot alter a posted event by reference.
      event = JSON.parse(JSON.generate(input), freeze: true)
      raise Invalid, "invalid event" unless event.is_a?(Hash)
      id, kind = event.values_at("id", "type")
      raise Invalid, "invalid event id" unless id.is_a?(String) && id.match?(/\A[a-zA-Z0-9_-]{1,80}\z/)
      fields = FIELDS[kind]
      raise Invalid, "invalid event shape" unless fields && event.keys.sort == (fields + %w[id type]).sort
      if @entries.key?(id)
        raise Invalid, "conflicting replay" unless @entries[id].eql?(event)
        return self
      end
      units = event["units"]
      if fields.include?("units")
        raise Invalid, "invalid credit units" unless units.is_a?(Integer) && units.between?((kind == "settle") ? 0 : 1, MAX_UNITS)
      end
      case kind
      when "grant"
        raise Invalid, "unknown grant source" unless SOURCES.include?(event["source"])
        raise Invalid, "wallet capacity" if balances.fetch(:issued) + units > MAX_UNITS
        @grants[id] = {issued: units, available: units, reserved: 0, consumed: 0, revoked: 0}
      when "reserve"
        grant = @grants.fetch(event["grant"]) { raise Invalid, "unknown grant" }
        raise Invalid, "insufficient units" if grant[:available] < units
        grant[:available] -= units
        grant[:reserved] += units
        @holds[id] = [event["grant"], units]
      when "settle", "release"
        ref, held = @holds.fetch(event["reservation"]) { raise Invalid, "unknown or closed reservation" }
        spent = (kind == "settle") ? units : 0
        raise Invalid, "settlement exceeds reservation" if spent > held
        grant = @grants.fetch(ref)
        grant[:reserved] -= held
        grant[:available] += held - spent
        grant[:consumed] += spent
        @settlements[id] = [ref, spent] if spent.positive?
        @holds.delete(event["reservation"])
      when "reverse_charge"
        ref, units = @settlements.fetch(event["settlement"]) { raise Invalid, "unknown or reversed charge" }
        grant = @grants.fetch(ref)
        grant[:consumed] -= units
        grant[:available] += units
        @settlements.delete(event["settlement"])
      when "revoke_grant"
        grant = @grants.fetch(event["grant"]) { raise Invalid, "unknown grant" }
        raise Invalid, "grant in use" unless grant[:available] == grant[:issued]
        grant[:revoked] = grant[:available]
        grant[:available] = 0
      end
      @entries[id] = event
      self
    end

    def balances
      %i[issued available reserved consumed revoked].to_h { |field| [field, @grants.values.sum { |grant| grant.fetch(field) }] }
    end

    def entries = @entries.values.freeze
  end
end
