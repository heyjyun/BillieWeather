module BillieCredits
  # Exactly-once credit charging for one metered task (docs/architecture/billie-credits-api.md §Metering
  # contract): reserve before the work, settle after it succeeded, release when it failed. All three ledger
  # writes are keyed from the caller's request key, so a retried request (lost response, client retry, job
  # retry) under the same key never charges twice.
  #
  #   outcome = BillieCredits::Metering.with_hold(user:, feature: "ask_billie.answer", request_key: request_id) do |hold|
  #     next cached_answer if hold.settled?   # an earlier attempt already finished and was charged
  #     call_the_provider
  #   end
  #   outcome.value, outcome.status ("not_chargeable" | "settled" | "expired"), outcome.charged_units
  #
  # While the feature flag is off, pricing is inactive or the feature has no tariff (the Production state),
  # the block simply runs: no wallet, no ledger line. Not wired into any request path yet.
  module Metering
    REQUEST_KEY = /\A[A-Za-z0-9:_.-]{1,120}\z/
    MAX_ATTEMPTS = 5

    Outcome = Data.define(:value, :status, :charged_units, :reservation_id, :replayed)

    # What the block sees. `charge = n` settles fewer units than were held (0..units); the default is all.
    class Hold
      attr_reader :reservation_id, :units, :status, :charge

      def initialize(reservation_id:, units:, status:, replayed:)
        @reservation_id = reservation_id
        @units = units
        @status = status
        @replayed = replayed
        @charge = units
      end

      def chargeable? = !reservation_id.nil?

      # The same request key was seen before (a retry).
      def replayed? = @replayed

      # An earlier attempt under this key already completed and was settled (possibly for 0 units): return its result, do not repeat the work.
      def settled? = status == "settled"

      def charge=(value)
        raise Errors::Invalid, "invalid credit units" unless value.is_a?(Integer) && value.between?(0, units)
        @charge = value
      end
    end

    module_function

    def with_hold(user:, feature:, request_key:, quantity: 1, ttl_seconds: nil, task_ref: nil)
      raise Errors::Invalid, "invalid request key" unless request_key.is_a?(String) && request_key.match?(REQUEST_KEY)
      estimate = Feature.enabled? ? Pricing.estimate(feature: feature, quantity: quantity) : nil
      unless estimate && estimate[:chargeable]
        value = yield Hold.new(reservation_id: nil, units: 0, status: "not_chargeable", replayed: false)
        return Outcome.new(value: value, status: "not_chargeable", charged_units: 0, reservation_id: nil, replayed: false)
      end
      suffix, hold = open_hold(user, feature, request_key, estimate, ttl_seconds, task_ref)
      begin
        value = yield hold
      rescue Exception # rubocop:disable Lint/RescueException -- a cancelled or killed task must not keep its hold
        # Only the attempt that opened the hold releases it. A replayed hold may belong to an earlier attempt
        # that is still running; releasing it here would let that attempt finish uncharged. If that attempt
        # is dead, the reaper closes the hold when it expires.
        release(user, hold, "release:#{request_key}#{suffix}") unless hold.settled? || hold.replayed?
        raise
      end
      settle(user, hold, value, request_key, suffix)
    end

    # The hold for this key. A retry finds the earlier attempt's reservation: still held (the attempt died
    # or is running) or settled (it finished) is reused; released or expired means that attempt failed and
    # was not charged, so the retry gets a new hold under the next attempt number.
    def open_hold(user, feature, request_key, estimate, ttl_seconds, task_ref)
      (1..MAX_ATTEMPTS).each do |attempt|
        suffix = (attempt == 1) ? "" : ":#{attempt}"
        key = "reserve:#{request_key}#{suffix}"
        # An earlier attempt under this key is found by the key alone: the reserve request digest includes the
        # current tariff and hold lifetime, and a policy change between attempts must not turn a retry into a
        # conflict (or hide a finished attempt).
        result = earlier_reserve(user, key) ||
          Accounting.reserve!(user: user, units: estimate[:units], feature: feature, idempotency_key: key,
            ttl_seconds: ttl_seconds, task_ref: task_ref, pricing_version: estimate[:pricing_version])
        status, expires_at, close_reason = result["replayed"] ? Reservation.where(public_id: result["reservation_id"]).pick(:status, :expires_at, :close_reason) : ["held", nil, nil]
        # A settlement of 0 units closes the hold as released/nothing_used: that attempt finished (free), it did not fail.
        status = "settled" if status == "released" && close_reason == "nothing_used"
        next if %w[released expired].include?(status)
        if status == "held" && expires_at && expires_at <= Time.current
          # The earlier attempt's hold ran out before the reaper saw it: it can no longer be settled, so a
          # retry on it would do the work for nothing. Close it (no charge) and take the next attempt.
          begin
            Accounting.release!(user: user, reservation_id: result["reservation_id"], idempotency_key: "release:#{request_key}#{suffix}", reason: "expired_before_retry")
          rescue Errors::ReservationClosed, Errors::Conflict
            # Closed meanwhile by the reaper or by the earlier attempt itself: either way it was not charged.
            nil
          end
          next
        end
        return [suffix, Hold.new(reservation_id: result["reservation_id"], units: result["units"], status: status, replayed: result["replayed"])]
      end
      raise Errors::RateLimited, "too many attempts under one request key"
    end

    # The stored result of an earlier reserve under `key`, marked as a replay; nil when there is none.
    def earlier_reserve(user, key)
      Feature.require!
      stored = Operation.joins(:wallet).where(billie_credit_wallets: {user_id: user.id}, idempotency_key: key, kind: "reserve").pick(:result)
      stored && stored.merge("replayed" => true)
    end

    def settle(user, hold, value, request_key, suffix)
      if hold.settled?
        charged = Reservation.where(public_id: hold.reservation_id).pick(:settled_units)
        return Outcome.new(value: value, status: "settled", charged_units: charged, reservation_id: hold.reservation_id, replayed: true)
      end
      result = Accounting.settle!(user: user, reservation_id: hold.reservation_id, units: hold.charge, idempotency_key: "settle:#{request_key}#{suffix}")
      Outcome.new(value: value, status: (result["status"] == "settled") ? "settled" : "not_charged", charged_units: result["settled_units"], reservation_id: hold.reservation_id,
        replayed: result["replayed"])
    rescue Errors::ReservationExpired
      # The work outlived its hold: nothing is charged, and the hold is closed now instead of waiting for the reaper.
      release(user, hold, "release:#{request_key}#{suffix}", reason: "expired_before_settle")
      Outcome.new(value: value, status: "expired", charged_units: 0, reservation_id: hold.reservation_id, replayed: false)
    rescue Errors::ReservationClosed, Errors::Conflict
      # A concurrent attempt under the same key closed it first; report what the ledger says.
      status, charged = Reservation.where(public_id: hold.reservation_id).pick(:status, :settled_units)
      Outcome.new(value: value, status: (status == "settled") ? "settled" : "expired", charged_units: charged.to_i, reservation_id: hold.reservation_id, replayed: true)
    end

    def release(user, hold, key, reason: "task_failed")
      Accounting.release!(user: user, reservation_id: hold.reservation_id, idempotency_key: key, reason: reason)
    rescue Errors::Base, ActiveRecord::ActiveRecordError => error
      # Already closed, or the database is unavailable: the reaper closes whatever is still held.
      Rails.logger.warn("[billie_credits] hold #{hold.reservation_id} not released: #{error.class}")
      nil
    end

    private_class_method :open_hold, :earlier_reserve, :settle, :release
  end
end
