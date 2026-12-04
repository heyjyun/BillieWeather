module BillieCredits
  # Internal credit-economy analytics (phase 39), derived only from posted ledger lines, claims and the
  # existing provider-cost meter. Developer-only. Hypothetical schedules are evaluated with the pure
  # BillieCredits::Ledger simulator (no wallet is written).
  module Analytics
    module_function

    def summary(since: 30.days.ago)
      entries = Entry.where(created_at: since..)
      by_kind = entries.group(:kind).sum(:units)
      by_source = Grant.where(created_at: since..).group(:source).sum(:units)
      claims = RewardClaim.where(created_at: since..)
      decided = claims.where(status: %w[validated issued rejected reversed]).count
      accepted = claims.where(status: %w[validated issued reversed]).count
      issued_contribution = Grant.where(source: "contribution", created_at: since..).sum(:units)
      provider_cost = provider_cost_since(since)
      {
        since: since.utc.iso8601,
        issued_units: by_kind.fetch("issue", 0), issued_by_source: by_source,
        consumed_units: by_kind.fetch("settle", 0) - by_kind.fetch("reverse_charge", 0),
        revoked_units: by_kind.fetch("revoke", 0), expired_units: by_kind.fetch("expire", 0),
        outstanding_units: Grant.active.sum(:available_units), reserved_units: Grant.sum(:reserved_units),
        feature_consumption: Entry.where(kind: "settle", created_at: since..).joins(:reservation).group("billie_credit_reservations.feature_key").sum(:units),
        claims: claims.group(:status).count, reward_validation_rate: decided.zero? ? nil : (accepted.to_f / decided).round(4),
        suspicious_claims: claims.where.not(suspicion_flags: []).count, reversed_claims: claims.where(status: "reversed").count,
        contribution_units_issued: issued_contribution,
        provider_cost: provider_cost,
        cost_per_validated_contribution: (provider_cost && accepted.positive?) ? (provider_cost[:amount].to_f / accepted).round(6) : nil,
        reconciliation: Reconciliation.check_all(limit: 200).slice(:wallets, :ok)
      }
    end

    # Provider cost from the existing meter (Ai::UsageEvent), reported separately from credit units.
    def provider_cost_since(since)
      return nil unless defined?(Ai::UsageEvent) && Ai::UsageEvent.column_names.include?("cost_micros")
      {amount: Ai::UsageEvent.where(created_at: since..).sum(:cost_micros) / 1_000_000.0, currency: "USD", source: "ai_usage_events"}
    rescue ActiveRecord::ActiveRecordError
      nil
    end

    # Replays a hypothetical schedule of postings through the pure simulator. Never touches wallets.
    def simulate(postings)
      ledger = Ledger.new.project_batch(postings)
      {balances: ledger.balances, entries: ledger.entries.size}
    end
  end
end
