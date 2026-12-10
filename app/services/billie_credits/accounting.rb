module BillieCredits
  # The only writer of credit balances (phases 30, 31, 34). Every write:
  #   1. locks the wallet row (after the membership grant, when RewardClaims is the caller),
  #   2. checks the (wallet, idempotency key) operation: the same request returns the stored result,
  #      a different request under the same key raises Errors::Conflict,
  #   3. locks the affected grants in id order and appends immutable ledger lines, moving units between
  #      the grants' projection buckets in the same transaction.
  # Units are integers. No method here charges for feedback, corrections or learning (Policy.free_feature?).
  #
  # Closed grants (docs/architecture/billie-credits-api.md §Durable accounting semantics): revoking or expiring a
  # grant takes its available units and closes it even while units are held. An open hold stays valid and may
  # still settle. Whatever comes back to a closed grant later (release, hold expiry, the unused part of a
  # settlement, a reversed charge) is swept by a `revoke` or `expire` line in the same operation, so a closed
  # grant never has available units and nothing is left where no operation can reach it.
  module Accounting
    MAX_UNITS = Ledger::MAX_UNITS
    KEY = /\A[A-Za-z0-9:_.-]{1,160}\z/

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
      # The request digest holds only what the caller asked for. The policy default below depends on the
      # clock, and a retry a moment later must still be the same request (a replay, not a conflict).
      requested_expiry = expires_at&.utc&.iso8601
      expires_at ||= (days = Policy.expiry_days(source)) && Time.current + days.days
      request = {source: source, units: units, expires_at: requested_expiry, restrictions: restrictions, provenance_type: provenance_type,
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
        grants = lock_grants(wallet, settles.map(&:grant_id)).index_by(&:id)
        line = 0
        forfeited = 0
        settles.each do |entry|
          grant = grants.fetch(entry.grant_id)
          line!(operation, line += 1, grant, "reverse_charge", entry.units, reservation: reservation, reverses: entry, memo: reason)
          swept = sweep!(operation, line + 1, grant, entry.units, reservation: reservation)
          line += 1 if swept.positive?
          forfeited += swept
        end
        reservation.update!(close_reason: "reversed")
        # forfeited_units: refunded into a grant that was revoked or had expired, so not spendable again.
        {"reservation_id" => reservation.public_id, "reversed_units" => settles.sum(&:units), "forfeited_units" => forfeited}
      end
    end

    # Take back unspent units of one grant (claim reversal, administrative correction). Spent units stay
    # spent; the result says how many were actually revoked. Without `units` the grant is closed: units
    # still held for a task may settle, and whatever is released later is revoked too (`held_units` says
    # how many are still out).
    def revoke_grant!(user:, grant_id:, idempotency_key:, units: nil, actor: nil, reason: nil)
      write(user: user, kind: "revoke", key: idempotency_key, request: {grant: grant_id.to_s, units: units, reason: reason}, actor: actor) do |wallet, operation|
        grant = wallet.grants.lock.find_by(public_id: grant_id.to_s) or raise Errors::Invalid, "unknown grant"
        take = units.nil? ? grant.available_units : [units!(units), grant.available_units].min
        line!(operation, 1, grant, "revoke", take, memo: reason) if take.positive?
        grant.update!(status: "revoked") if units.nil? && grant.status == "active"
        {"grant_id" => grant.public_id, "revoked_units" => take, "held_units" => grant.reserved_units}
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

    # Reaper: release every hold past its expiry, exactly once (idempotency key per reservation). Returns
    # how many holds were closed; sweep_reservations! reports the details.
    def expire_reservations!(now: Time.current, limit: 500) = sweep_reservations!(now: now, batch: limit).fetch(:expired)

    # The reaper with its report: works through overdue holds in batches until none is left (at most
    # `max_batches`), each hold in its own transaction, so one failing wallet cannot stop the others.
    # A frozen wallet is still swept: closing a hold spends nothing.
    # => {expired:, failed:, failures: [{reservation:, error:}], remaining:}
    def sweep_reservations!(now: Time.current, batch: 500, max_batches: 200)
      expired = 0
      failures = []
      last_id = 0
      max_batches.times do
        rows = Reservation.held.where(expires_at: ..now).where("id > ?", last_id).order(:id).limit(batch).pluck(:id, :wallet_id, :public_id)
        break if rows.empty?
        last_id = rows.last.first
        rows.each do |_id, wallet_id, public_id|
          result = write(wallet: Wallet.find(wallet_id), kind: "expire_reservation", key: "expire-reservation:#{public_id}", request: {reservation: public_id}, system: true) do |locked, operation|
            reservation = locked.reservations.lock.find_by!(public_id: public_id)
            # Settled or released by its task between the scan and this lock: nothing to do.
            next({"reservation_id" => public_id, "skipped" => true}) unless reservation.held?
            close!(operation, reservation, charge: 0, status: "expired", reason: "expired")
          end
          expired += 1 unless result["skipped"] || result["replayed"]
        rescue Errors::Disabled
          raise
        rescue => error
          Rails.logger.warn("[billie_credits] hold #{public_id} not expired: #{error.class}")
          failures << {reservation: public_id, error: error.class.name}
        end
      end
      {expired: expired, failed: failures.size, failures: failures.first(50), remaining: Reservation.held.where(expires_at: ..now).count}
    end

    # Expire grants past expires_at: their available units expire and the grant is closed, also when units
    # are still held (the hold may settle; what it releases later expires in that operation). Inert while
    # the ledger policy disables expiry (D02). Returns how many grants were closed.
    def expire_grants!(now: Time.current) = sweep_grants!(now: now).fetch(:expired)

    # => {expired:, failed:, failures: [{grant:, error:}]}
    def sweep_grants!(now: Time.current, batch: 500, max_batches: 200)
      return {expired: 0, failed: 0, failures: []} unless Policy.expiry_enabled?
      expired = 0
      failures = []
      last_id = 0
      max_batches.times do
        rows = Grant.active.where(expires_at: ..now).where("id > ?", last_id).order(:id).limit(batch).pluck(:id, :wallet_id, :public_id)
        break if rows.empty?
        last_id = rows.last.first
        rows.each do |_id, wallet_id, public_id|
          # Keyed by grant: it closes exactly once. (Before WS09 a grant with held units stayed active under
          # this same key; such a grant is closed here on a different key so the stored replay cannot hide it.)
          key = Operation.exists?(wallet_id: wallet_id, idempotency_key: "expire-grant:#{public_id}") ? "expire-grant:#{public_id}:close" : "expire-grant:#{public_id}"
          result = write(wallet: Wallet.find(wallet_id), kind: "expire_grant", key: key, request: {grant: public_id}, system: true) do |locked, operation|
            grant = locked.grants.lock.find_by!(public_id: public_id)
            next({"grant_id" => public_id, "skipped" => true}) unless grant.status == "active"
            units = grant.available_units
            line!(operation, 1, grant, "expire", units) if units.positive?
            grant.update!(status: "expired")
            {"grant_id" => public_id, "expired_units" => units, "held_units" => grant.reserved_units}
          end
          expired += 1 unless result["skipped"] || result["replayed"]
        rescue Errors::Disabled
          raise
        rescue => error
          Rails.logger.warn("[billie_credits] grant #{public_id} not expired: #{error.class}")
          failures << {grant: public_id, error: error.class.name}
        end
      end
      {expired: expired, failed: failures.size, failures: failures.first(50)}
    end

    # Repair for units stranded before WS09 (a closed grant that got units back and kept them available):
    # each such grant gets one sweeping line. Nothing creates new ones, so this is normally a no-op.
    # Pages by id, so a grant that keeps failing cannot hold back the ones after it.
    def sweep_closed_grants!(batch: 500, max_batches: 200)
      swept_grants = 0
      last_id = 0
      max_batches.times do
        rows = Grant.where.not(status: "active").where("available_units > 0").where("id > ?", last_id).order(:id).limit(batch).pluck(:id, :wallet_id, :public_id)
        break if rows.empty?
        last_id = rows.last.first
        swept_grants += rows.count { |_id, wallet_id, public_id| sweep_closed_grant(wallet_id, public_id) }
      end
      swept_grants
    end

    def sweep_closed_grant(wallet_id, public_id)
      result = write(wallet: Wallet.find(wallet_id), kind: "sweep_closed_grant", key: "sweep-closed-grant:#{public_id}", request: {grant: public_id}, system: true) do |locked, operation|
        grant = locked.grants.lock.find_by!(public_id: public_id)
        swept = (grant.status == "active") ? 0 : sweep!(operation, 1, grant, grant.available_units)
        {"grant_id" => public_id, "swept_units" => swept}
      end
      !result["replayed"] && result["swept_units"].positive?
    rescue Errors::Disabled
      raise
    rescue => error
      Rails.logger.warn("[billie_credits] closed grant #{public_id} not swept: #{error.class}")
      false
    end

    # --- internals -------------------------------------------------------------------------------

    # system: maintenance (hold and grant expiry) also runs on a frozen wallet; it never spends.
    def write(kind:, key:, request:, user: nil, wallet: nil, actor: nil, system: false)
      Feature.require!
      raise Errors::Invalid, "invalid idempotency key" unless key.is_a?(String) && key.match?(KEY)
      digest = Digest::SHA256.hexdigest(JSON.generate(canonical(request.merge(kind: kind))))
      wallet ||= Wallet.for!(user)
      # requires_new: inside a caller's transaction (RewardClaims) this is a savepoint, so a refused write
      # leaves none of its lines behind even when the caller rescues the error and carries on.
      Wallet.transaction(requires_new: true) do
        wallet.lock!
        raise Errors::Forbidden, "wallet frozen" unless system || wallet.status == "active"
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

    # `returned` units just came back to `grant` (release or reversed charge). On a closed grant they are
    # taken at once: revoked with a revoked grant, expired with an expired one or one past its expiry date.
    # Returns the units swept (0 for an open grant).
    def sweep!(operation, line, grant, returned, reservation: nil)
      return 0 unless returned.positive?
      kind = if grant.status == "revoked"
        "revoke"
      elsif %w[expired exhausted].include?(grant.status) || (Policy.expiry_enabled? && grant.expires_at && grant.expires_at <= Time.current)
        "expire"
      end
      return 0 unless kind
      line!(operation, line, grant, kind, returned, reservation: reservation, memo: "returned to a closed grant")
      returned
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
      forfeited = 0
      allocations.each do |allocation|
        grant = grants.fetch(allocation.grant_id)
        spend = [remaining, allocation.units].min
        line!(operation, line += 1, grant, "settle", spend, reservation: reservation) if spend.positive?
        if allocation.units > spend
          line!(operation, line += 1, grant, "release", allocation.units - spend, reservation: reservation)
          swept = sweep!(operation, line + 1, grant, allocation.units - spend, reservation: reservation)
          line += 1 if swept.positive?
          forfeited += swept
        end
        remaining -= spend
      end
      reservation.update!(status: status, settled_units: charge, closed_at: Time.current, close_reason: reason)
      # forfeited_units: the part of released_units that went back to a revoked or expired grant.
      {"reservation_id" => reservation.public_id, "status" => status, "settled_units" => charge, "released_units" => reservation.units - charge,
       "forfeited_units" => forfeited}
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

    private_class_method :sweep_closed_grant, :write, :line!, :sweep!, :spendable_grants, :allowed_feature?, :lock_grants, :held_reservation!, :close!, :units!, :integer, :normalize_restrictions, :canonical
  end
end
