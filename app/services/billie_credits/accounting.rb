module BillieCredits
  # The only writer of credit balances (phases 30, 31, 34). Every write:
  #   1. locks the wallet row (after the membership grant, when RewardClaims is the caller),
  #   2. checks the (wallet, idempotency key) operation: the same request returns the stored result,
  #      a different request under the same key raises Errors::Conflict,
  #   3. locks the affected grants in id order and appends immutable ledger lines, moving units between
  #      the grants' projection buckets in the same transaction.
  # Units are integers. No method here charges for feedback, corrections or learning (Policy.free_feature?).
  module Accounting
    MAX_UNITS = Ledger::MAX_UNITS
    KEY = /\A[A-Za-z0-9:_.\-]{1,160}\z/

    module_function

    # Issue a grant from an issuable source (promotional, compensation, referral by default). Contribution
    # credits come only from RewardClaims.issue!; purchased and subscription credits stay off (D02).
    def grant!(user:, source:, units:, idempotency_key:, actor: nil, expires_at: nil, restrictions: {}, provenance_type: nil, provenance_ref: nil, memo: nil)
      source = source.to_s
      raise Errors::Invalid, "unknown source" unless Grant::SOURCES.include?(source)
      raise Errors::Forbidden, "#{source} credits cannot be issued directly" unless Policy.issuable_source?(source)
      create_grant!(user: user, source: source, units: units, idempotency_key: idempotency_key, actor: actor, expires_at: expires_at,
        restrictions: restrictions, provenance_type: provenance_type, provenance_ref: provenance_ref, memo: memo)
    end

    # Internal entry points for RewardClaims (contribution) and Allocations (subscription). Callers hold
    # the locks and checks their source requires.
    def create_grant!(user:, source:, units:, idempotency_key:, actor: nil, expires_at: nil, restrictions: {}, provenance_type: nil,
      provenance_ref: nil, memo: nil, reward_claim: nil, allocation_period_key: nil, policy_version: nil)
      units = units!(units)
      restrictions = normalize_restrictions(restrictions)
      # Expiry follows the ledger policy (inert while disabled; contribution credits default to never).
      expires_at = nil unless Policy.expiry_enabled?
      expires_at ||= (days = Policy.expiry_days(source)) && Time.current + days.days
      request = {source: source, units: units, expires_at: expires_at&.utc&.iso8601, restrictions: restrictions, provenance_type: provenance_type,
                 provenance_ref: provenance_ref, reward_claim: reward_claim&.public_id, allocation_period_key: allocation_period_key}
      write(user: user, kind: "grant", key: idempotency_key, request: request, actor: actor) do |wallet, operation|
        issued = wallet.grants.sum(:units)
        raise Errors::Invalid, "wallet capacity" if issued + units > MAX_UNITS
        grant = wallet.grants.create!(source: source, units: units, available_units: units, expires_at: expires_at, restrictions: restrictions,
          provenance_type: provenance_type, provenance_ref: provenance_ref, reward_claim_id: reward_claim&.id, allocation_period_key: allocation_period_key,
          policy_version: policy_version || Policy.ledger_version, created_by_id: actor&.id)
        line!(operation, 1, grant, "issue", units, memo: memo, apply: false)
        {"grant_id" => grant.public_id, "source" => source, "units" => units}
      end
    end

    # Hold credits for one task. Grants are chosen by consumption priority (earliest enabled expiry, then
    # source priority, then id) and locked in id order. All or nothing.
    def reserve!(user:, units:, feature:, idempotency_key:, ttl_seconds: nil, task_ref: nil, pricing_version: nil)
      feature = feature.to_s
      raise Errors::Forbidden, "#{feature} never consumes credits" if Policy.free_feature?(feature)
      raise Errors::Invalid, "invalid feature" unless feature.match?(/\A[a-z0-9_.]{1,80}\z/)
      units = units!(units)
      ttl = Policy.reservation_ttl(ttl_seconds)
      request = {units: units, feature: feature, ttl: ttl.to_i, task_ref: task_ref, pricing_version: pricing_version}
      write(user: user, kind: "reserve", key: idempotency_key, request: request) do |wallet, operation|
        grants = spendable_grants(wallet, feature)
        raise Errors::InsufficientCredits, "insufficient credits" if grants.sum(&:available_units) < units
        reservation = wallet.reservations.create!(units: units, feature_key: feature, task_ref: task_ref, pricing_version: pricing_version,
          expires_at: Time.current + ttl)
        remaining = units
        grants.each_with_index do |grant, index|
          break if remaining.zero?
          take = [remaining, grant.available_units].min
          next if take.zero?
          line!(operation, index + 1, grant, "reserve", take, reservation: reservation)
          remaining -= take
        end
        {"reservation_id" => reservation.public_id, "units" => units, "expires_at" => reservation.expires_at.utc.iso8601}
      end
    end

    # Charge `units` (0..held) of a held reservation for a successful task and release the remainder to
    # the original grants, in the original consumption order. An expired hold cannot be settled.
    def settle!(user:, reservation_id:, units:, idempotency_key:)
      units = integer(units)
      raise Errors::Invalid, "invalid credit units" unless units && units >= 0
      write(user: user, kind: "settle", key: idempotency_key, request: {reservation: reservation_id.to_s, units: units}) do |wallet, operation|
        reservation = held_reservation!(wallet, reservation_id)
        raise Errors::Invalid, "settlement exceeds reservation" if units > reservation.units
        close!(operation, reservation, charge: units, status: units.zero? ? "released" : "settled", reason: units.zero? ? "nothing_used" : "settled")
      end
    end

    # Return the whole hold (failed or cancelled task). Failed tasks are never charged.
    def release!(user:, reservation_id:, idempotency_key:, reason: "task_failed")
      reason = reason.to_s.first(40)
      write(user: user, kind: "release", key: idempotency_key, request: {reservation: reservation_id.to_s, reason: reason}) do |wallet, operation|
        reservation = held_reservation!(wallet, reservation_id, allow_expired: true)
        close!(operation, reservation, charge: 0, status: "released", reason: reason)
      end
    end

    # Reverse an incorrect charge: every settle line of the reservation gets one reverse_charge line
    # (a unique index on reverses_entry_id makes a second reversal impossible).
    def reverse_charge!(user:, reservation_id:, idempotency_key:, actor: nil, reason: nil)
      write(user: user, kind: "reverse_charge", key: idempotency_key, request: {reservation: reservation_id.to_s, reason: reason}, actor: actor) do |wallet, operation|
        reservation = wallet.reservations.lock.find_by(public_id: reservation_id.to_s) or raise Errors::Invalid, "unknown reservation"
        settles = reservation.entries.where(kind: "settle").order(:line).to_a
        raise Errors::ReservationClosed, "nothing to reverse" if settles.empty? || Entry.exists?(reverses_entry_id: settles.map(&:id))
        lock_grants(wallet, settles.map(&:grant_id))
        settles.each_with_index { |entry, index| line!(operation, index + 1, entry.grant, "reverse_charge", entry.units, reservation: reservation, reverses: entry, memo: reason) }
        reservation.update!(close_reason: "reversed")
        {"reservation_id" => reservation.public_id, "reversed_units" => settles.sum(&:units)}
      end
    end

    # Take back unspent units of one grant (claim reversal, administrative correction). Spent units stay
    # spent; the result says how many were actually revoked.
    def revoke_grant!(user:, grant_id:, idempotency_key:, units: nil, actor: nil, reason: nil)
      write(user: user, kind: "revoke", key: idempotency_key, request: {grant: grant_id.to_s, units: units, reason: reason}, actor: actor) do |wallet, operation|
        grant = wallet.grants.lock.find_by(public_id: grant_id.to_s) or raise Errors::Invalid, "unknown grant"
        take = units.nil? ? grant.available_units : [units!(units), grant.available_units].min
        line!(operation, 1, grant, "revoke", take, memo: reason) if take.positive?
        grant.update!(status: "revoked") if units.nil?
        {"grant_id" => grant.public_id, "revoked_units" => take}
      end
    end

    # Developer adjustment: a positive amount issues a compensation grant, a negative amount revokes
    # available units in consumption order. Never touches contribution provenance.
    def adjust!(user:, units:, actor:, reason:, idempotency_key:)
      raise Errors::Forbidden, "developer only" unless actor&.developer?
      raise Errors::Invalid, "reason required" if reason.to_s.strip.empty?
      units = integer(units)
      raise Errors::Invalid, "invalid credit units" unless units && units != 0 && units.abs <= MAX_UNITS
      if units.positive?
        return create_grant!(user: user, source: "compensation", units: units, idempotency_key: idempotency_key, actor: actor,
          provenance_type: "adjustment", provenance_ref: "admin:#{actor.id}", memo: reason.to_s.first(200))
      end
      write(user: user, kind: "adjust", key: idempotency_key, request: {units: units, reason: reason}, actor: actor) do |wallet, operation|
        grants = spendable_grants(wallet, nil)
        raise Errors::InsufficientCredits, "insufficient credits" if grants.sum(&:available_units) < units.abs
        remaining = units.abs
        grants.each_with_index do |grant, index|
          break if remaining.zero?
          take = [remaining, grant.available_units].min
          next if take.zero?
          line!(operation, index + 1, grant, "revoke", take, memo: reason.to_s.first(200))
          remaining -= take
        end
        {"units" => units}
      end
    end

    # Reaper: release every hold past its expiry, exactly once (idempotency key per reservation).
    def expire_reservations!(now: Time.current, limit: 500)
      Reservation.held.where(expires_at: ..now).order(:id).limit(limit).pluck(:id, :wallet_id, :public_id).count do |_id, wallet_id, public_id|
        wallet = Wallet.find(wallet_id)
        write(wallet: wallet, kind: "expire_reservation", key: "expire-reservation:#{public_id}", request: {reservation: public_id}) do |locked, operation|
          reservation = locked.reservations.lock.find_by!(public_id: public_id)
          next({"reservation_id" => public_id, "skipped" => true}) unless reservation.held?
          close!(operation, reservation, charge: 0, status: "expired", reason: "expired")
        end
        true
      end
    end

    # Expire unspent units of grants past expires_at. Inert while the ledger policy disables expiry (D02).
    def expire_grants!(now: Time.current)
      return 0 unless Policy.expiry_enabled?
      Grant.active.where(expires_at: ..now).where("available_units > 0").pluck(:id, :wallet_id, :public_id).count do |_id, wallet_id, public_id|
        write(wallet: Wallet.find(wallet_id), kind: "expire_grant", key: "expire-grant:#{public_id}", request: {grant: public_id}) do |locked, operation|
          grant = locked.grants.lock.find_by!(public_id: public_id)
          line!(operation, 1, grant, "expire", grant.available_units) if grant.available_units.positive?
          grant.update!(status: "expired") if grant.reserved_units.zero?
          {"grant_id" => public_id}
        end
      end
    end

    # --- internals -------------------------------------------------------------------------------

    def write(kind:, key:, request:, user: nil, wallet: nil, actor: nil)
      Feature.require!
      raise Errors::Invalid, "invalid idempotency key" unless key.is_a?(String) && key.match?(KEY)
      digest = Digest::SHA256.hexdigest(JSON.generate(canonical(request.merge(kind: kind))))
      wallet ||= Wallet.for!(user)
      Wallet.transaction do
        wallet.lock!
        raise Errors::Forbidden, "wallet frozen" unless wallet.status == "active"
        if (existing = wallet.operations.find_by(idempotency_key: key))
          raise Errors::Conflict, "idempotency key reused for a different request" unless existing.request_digest == digest
          next existing.result.merge("replayed" => true)
        end
        operation = wallet.operations.create!(kind: kind, idempotency_key: key, request_digest: digest, actor_id: actor&.id, created_at: Time.current)
        result = yield(wallet, operation).merge("operation_id" => operation.public_id, "kind" => kind)
        operation.update_columns(result: result)
        result.merge("replayed" => false)
      end
    end

    def line!(operation, line, grant, kind, units, reservation: nil, reverses: nil, memo: nil, apply: true)
      if apply
        Entry::DELTAS.fetch(kind).each { |bucket, sign| grant[bucket] += sign * units }
        grant.save!
      end
      Entry.create!(wallet_id: operation.wallet_id, operation: operation, line: line, grant: grant, reservation: reservation,
        reverses_entry: reverses, kind: kind, units: units, memo: memo, created_at: Time.current)
    end

    def spendable_grants(wallet, feature)
      now = Time.current
      candidates = wallet.grants.active.where("available_units > 0").order(:id).lock.to_a
      candidates.select! { |grant| !(Policy.expiry_enabled? && grant.expires_at && grant.expires_at <= now) }
      candidates.select! { |grant| allowed_feature?(grant, feature) }
      candidates.sort_by do |grant|
        expiry = (Policy.expiry_enabled? && grant.expires_at) ? grant.expires_at.to_f : Float::INFINITY
        [expiry, Policy.source_priority(grant.source), grant.id]
      end
    end

    def allowed_feature?(grant, feature)
      features = grant.restrictions["features"]
      features.blank? || (feature && features.include?(feature))
    end

    def lock_grants(wallet, ids) = wallet.grants.where(id: ids.uniq.sort).order(:id).lock.to_a

    def held_reservation!(wallet, public_id, allow_expired: false)
      reservation = wallet.reservations.lock.find_by(public_id: public_id.to_s) or raise Errors::Invalid, "unknown reservation"
      raise Errors::ReservationClosed, "reservation is #{reservation.status}" unless reservation.held?
      raise Errors::ReservationExpired, "reservation expired" if !allow_expired && reservation.expires_at <= Time.current
      reservation
    end

    # Settle `charge` units against the reservation's allocations in their original order, release the rest.
    def close!(operation, reservation, charge:, status:, reason:)
      allocations = reservation.entries.where(kind: "reserve").order(:line).to_a
      grants = lock_grants(reservation.wallet, allocations.map(&:grant_id)).index_by(&:id)
      remaining = charge
      line = 0
      allocations.each do |allocation|
        grant = grants.fetch(allocation.grant_id)
        spend = [remaining, allocation.units].min
        line!(operation, line += 1, grant, "settle", spend, reservation: reservation) if spend.positive?
        line!(operation, line += 1, grant, "release", allocation.units - spend, reservation: reservation) if allocation.units > spend
        remaining -= spend
      end
      reservation.update!(status: status, settled_units: charge, closed_at: Time.current, close_reason: reason)
      {"reservation_id" => reservation.public_id, "status" => status, "settled_units" => charge, "released_units" => reservation.units - charge}
    end

    def units!(units)
      value = integer(units)
      raise Errors::Invalid, "invalid credit units" unless value&.between?(1, MAX_UNITS)
      value
    end

    # Integers only: a float, "1.5" or "1e3" is refused rather than truncated.
    def integer(value)
      return value if value.is_a?(Integer)
      Integer(value, 10) if value.is_a?(String) && value.match?(/\A-?\d{1,16}\z/)
    end

    def normalize_restrictions(value)
      value = (value || {}).to_h.stringify_keys.slice("features")
      raise Errors::Invalid, "invalid restrictions" unless value.fetch("features", []).is_a?(Array) && value.fetch("features", []).all?(String)
      value
    end

    def canonical(value)
      case value
      when Hash then value.map { |k, v| [k.to_s, canonical(v)] }.sort_by(&:first).to_h
      when Array then value.map { |v| canonical(v) }
      else value
      end
    end

    private_class_method :write, :line!, :spendable_grants, :allowed_feature?, :lock_grants, :held_reservation!, :close!, :units!, :integer, :normalize_restrictions, :canonical
  end
end
