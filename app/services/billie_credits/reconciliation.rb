module BillieCredits
  # Replays a wallet's immutable ledger lines and compares the result with the grants' and
  # reservations' stored projections (the snapshot the writer maintains). Read-only: a mismatch is
  # reported, never auto-corrected.
  module Reconciliation
    module_function

    def check(wallet)
      expected = Hash.new { |hash, id| hash[id] = Grant::BUCKETS.index_with(0) }
      issued = Hash.new(0)
      held = Hash.new(0)
      settled = Hash.new(0)
      wallet.entries.order(:id).each do |entry|
        Entry::DELTAS.fetch(entry.kind).each { |bucket, sign| expected[entry.grant_id][bucket] += sign * entry.units }
        issued[entry.grant_id] += entry.units if entry.kind == "issue"
        next unless entry.reservation_id
        case entry.kind
        when "reserve" then held[entry.reservation_id] += entry.units
        when "release" then held[entry.reservation_id] -= entry.units
        when "settle"
          held[entry.reservation_id] -= entry.units
          settled[entry.reservation_id] += entry.units
        end
      end
      mismatches = []
      wallet.grants.order(:id).each do |grant|
        mismatches << {grant: grant.public_id, field: "units", stored: grant.units, ledger: issued[grant.id]} unless issued[grant.id] == grant.units
        Grant::BUCKETS.each do |bucket|
          ledger = expected[grant.id][bucket]
          mismatches << {grant: grant.public_id, field: bucket.to_s, stored: grant[bucket], ledger: ledger} unless ledger == grant[bucket]
        end
      end
      wallet.reservations.order(:id).each do |reservation|
        open_units = reservation.held? ? reservation.units : 0
        mismatches << {reservation: reservation.public_id, field: "held", stored: open_units, ledger: held[reservation.id]} unless open_units == held[reservation.id]
        mismatches << {reservation: reservation.public_id, field: "settled_units", stored: reservation.settled_units, ledger: settled[reservation.id]} unless reservation.settled_units == settled[reservation.id]
      end
      {wallet_id: wallet.public_id, ok: mismatches.empty?, entries: wallet.entries.count, mismatches: mismatches}
    end

    def check_all(limit: 1_000)
      results = Wallet.order(:id).limit(limit).map { |wallet| check(wallet) }
      {wallets: results.size, ok: results.all? { |result| result[:ok] }, failures: results.reject { |result| result[:ok] }}
    end
  end
end
