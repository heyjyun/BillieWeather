module BillieCredits
  # Replays a wallet's immutable ledger lines and compares the result with the grants' and
  # reservations' stored projections (the snapshot the writer maintains), then checks the accounting
  # invariants (docs/architecture/billie-credits-api.md §Durable accounting semantics). Read-only: a
  # mismatch or violation is reported, never auto-corrected.
  #
  #   mismatches   stored projection differs from the ledger replay
  #   violations   an invariant does not hold:
  #     unbalanced_grant      available + reserved + consumed + revoked + expired != units
  #     negative_bucket       a bucket below zero
  #     stranded_units        a closed (revoked/expired) grant with available units
  #     reserved_without_hold a grant's reserved units differ from what open holds allocate to it
  #     closed_hold_open      a closed reservation whose ledger lines still hold units
  #     overdue_hold          a held reservation more than OVERDUE_GRACE past its expiry (reaper not running)
  #     operation_without_lines  a grant or reserve operation that posted no ledger line
  module Reconciliation
    OVERDUE_GRACE = 1.hour
    FAILURE_SAMPLE = 100

    module_function

    # Runs under a shared lock on the wallet row: every ledger writer takes that row FOR UPDATE first, so no
    # write can commit between the statements below and a busy wallet is never reported as broken.
    def check(wallet, now: Time.current)
      Wallet.transaction(requires_new: true) do
        wallet.lock!("FOR SHARE")
        check_locked(wallet, now)
      end
    end

    def check_locked(wallet, now)
      expected = Hash.new { |hash, id| hash[id] = Grant::BUCKETS.index_with(0) }
      issued = Hash.new(0)
      held = Hash.new(0)
      settled = Hash.new(0)
      held_by_grant = Hash.new(0)
      wallet.entries.order(:id).pluck(:kind, :units, :grant_id, :reservation_id).each do |kind, units, grant_id, reservation_id|
        Entry::DELTAS.fetch(kind).each { |bucket, sign| expected[grant_id][bucket] += sign * units }
        issued[grant_id] += units if kind == "issue"
        next unless reservation_id
        case kind
        when "reserve"
          held[reservation_id] += units
          held_by_grant[grant_id] += units
        when "release"
          held[reservation_id] -= units
          held_by_grant[grant_id] -= units
        when "settle"
          held[reservation_id] -= units
          held_by_grant[grant_id] -= units
          settled[reservation_id] += units
        end
      end
      mismatches = []
      violations = []
      wallet.grants.order(:id).each do |grant|
        mismatches << {grant: grant.public_id, field: "units", stored: grant.units, ledger: issued[grant.id]} unless issued[grant.id] == grant.units
        Grant::BUCKETS.each do |bucket|
          ledger = expected[grant.id][bucket]
          mismatches << {grant: grant.public_id, field: bucket.to_s, stored: grant[bucket], ledger: ledger} unless ledger == grant[bucket]
          violations << {invariant: "negative_bucket", grant: grant.public_id, field: bucket.to_s, units: grant[bucket]} if grant[bucket].negative?
        end
        total = Grant::BUCKETS.sum { |bucket| grant[bucket] }
        violations << {invariant: "unbalanced_grant", grant: grant.public_id, units: grant.units, buckets: total} unless total == grant.units
        violations << {invariant: "stranded_units", grant: grant.public_id, status: grant.status, units: grant.available_units} if grant.status != "active" && grant.available_units.positive?
        unless held_by_grant[grant.id] == grant.reserved_units
          violations << {invariant: "reserved_without_hold", grant: grant.public_id, reserved: grant.reserved_units, held: held_by_grant[grant.id]}
        end
      end
      wallet.reservations.order(:id).each do |reservation|
        open_units = reservation.held? ? reservation.units : 0
        mismatches << {reservation: reservation.public_id, field: "held", stored: open_units, ledger: held[reservation.id]} unless open_units == held[reservation.id]
        mismatches << {reservation: reservation.public_id, field: "settled_units", stored: reservation.settled_units, ledger: settled[reservation.id]} unless reservation.settled_units == settled[reservation.id]
        violations << {invariant: "closed_hold_open", reservation: reservation.public_id, units: held[reservation.id]} if !reservation.held? && held[reservation.id] != 0
        if reservation.held? && reservation.expires_at < now - OVERDUE_GRACE
          violations << {invariant: "overdue_hold", reservation: reservation.public_id, expired_at: reservation.expires_at.utc.iso8601}
        end
      end
      wallet.operations.where(kind: %w[grant reserve]).where.missing(:entries).pluck(:public_id, :kind).each do |public_id, kind|
        violations << {invariant: "operation_without_lines", operation: public_id, kind: kind}
      end
      {wallet_id: wallet.public_id, ok: mismatches.empty? && violations.empty?, entries: wallet.entries.count, mismatches: mismatches, violations: violations}
    end

    # Wallets in batches. `limit` bounds a synchronous caller (the admin reconciliation page keeps the
    # previous default of 1,000) and `truncated` says when it cut the walk short; Maintenance passes
    # `limit: nil` to check every wallet. `failures` is a sample; `failure_count` is exact.
    def check_all(limit: 1_000, now: Time.current)
      checked = 0
      failure_count = 0
      failures = []
      Wallet.find_each(batch_size: 200) do |wallet|
        break if limit && checked >= limit
        result = check(wallet, now: now)
        checked += 1
        next if result[:ok]
        failure_count += 1
        failures << result if failures.size < FAILURE_SAMPLE
      end
      {wallets: checked, ok: failure_count.zero?, failure_count: failure_count, failures: failures, truncated: !!(limit && Wallet.count > checked)}
    end

    private_class_method :check_locked
  end
end
