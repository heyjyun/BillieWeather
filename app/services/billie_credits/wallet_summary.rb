module BillieCredits
  # The owner-scoped read model behind every credits API and the Settings "Plan & Credits" section
  # (contract "billie-credits/1"). Never creates a wallet; exposes public ids only.
  module WalletSummary
    CONTRACT = "billie-credits/1"
    PAGE = 50

    module_function

    def wallet(user) = Wallet.find_by(user_id: user.id)

    def summary(user)
      wallet = wallet(user)
      grants = wallet ? wallet.grants.to_a : []
      active = grants.select { |grant| grant.status == "active" }
      claims = RewardClaim.where(user_id: user.id)
      open = claims.open.to_a
      {
        contract: CONTRACT,
        enabled: Feature.enabled?,
        available: active.sum(&:available_units),
        reserved: grants.sum(&:reserved_units),
        consumed: grants.sum(&:consumed_units),
        issued: grants.sum(&:units),
        pending_rewards: open.sum { |claim| claim.approved_units || claim.quoted_units },
        pending_claims: open.size,
        breakdown: Grant::SOURCES.map do |source|
          of = grants.select { |grant| grant.source == source }
          {source: source, issued: of.sum(&:units), available: of.select { |g| g.status == "active" }.sum(&:available_units), reserved: of.sum(&:reserved_units), consumed: of.sum(&:consumed_units)}
        end,
        expiry: {enabled: Policy.expiry_enabled?, next_expiring_at: (Policy.expiry_enabled? ? active.filter_map(&:expires_at).min&.utc&.iso8601 : nil)},
        membership: membership(user),
        contributions: {earned: grants.select { |grant| grant.source == "contribution" }.sum(&:units), validated: claims.where(status: %w[validated issued]).count, issued: claims.where(status: "issued").count},
        get_credits: {available: false, reason: "not_activated"},
        policy: {ledger: Policy.ledger_version, rewards: RewardPolicy.version, pricing: Policy.pricing_version, provisional: true}
      }
    end

    def membership(user)
      {founding_member: Community::MembershipEntitlements.contribution_grant(user).exists?,
       contribution_rewards: Community::MembershipEntitlements.contribution_rewards?(user)}
    end

    def grants(user)
      return [] unless (wallet = wallet(user))
      wallet.grants.order(id: :desc).limit(200).map { |grant| grant_json(grant) }
    end

    def grant_json(grant)
      {id: grant.public_id, source: grant.source, units: grant.units, available: grant.available_units, reserved: grant.reserved_units,
       consumed: grant.consumed_units, revoked: grant.revoked_units, expired: grant.expired_units, status: grant.status,
       expires_at: grant.expires_at&.utc&.iso8601, expiry_active: Policy.expiry_enabled? && grant.expires_at.present?,
       provenance: {type: grant.provenance_type, ref: grant.provenance_ref}, created_at: grant.created_at.utc.iso8601}
    end

    # Newest first, cursor = the last entry id seen (opaque public id).
    def entries(user, before: nil, limit: PAGE)
      return {entries: [], next_cursor: nil} unless (wallet = wallet(user))
      scope = wallet.entries.includes(:grant, :reservation, :operation).order(id: :desc)
      if before.present? && (cursor = wallet.entries.find_by(public_id: before.to_s))
        scope = scope.where(id: ...cursor.id)
      end
      limit = limit.to_i.clamp(1, 200)
      rows = scope.limit(limit + 1).to_a
      page = rows.first(limit)
      {entries: page.map { |entry| entry_json(entry) }, next_cursor: (rows.size > limit) ? page.last.public_id : nil}
    end

    def entry_json(entry)
      {id: entry.public_id, kind: entry.kind, units: entry.units, source: entry.grant.source, grant_id: entry.grant.public_id,
       reservation_id: entry.reservation&.public_id, feature: entry.reservation&.feature_key, operation: entry.operation.kind,
       memo: entry.memo, created_at: entry.created_at.utc.iso8601}
    end

    def reservations(user)
      return [] unless (wallet = wallet(user))
      wallet.reservations.order(id: :desc).limit(100).map do |reservation|
        {id: reservation.public_id, status: reservation.status, units: reservation.units, settled_units: reservation.settled_units,
         feature: reservation.feature_key, expires_at: reservation.expires_at.utc.iso8601, closed_at: reservation.closed_at&.utc&.iso8601,
         close_reason: reservation.close_reason}
      end
    end

    def rewards(user)
      RewardClaim.where(user_id: user.id).order(id: :desc).limit(200).map { |claim| claim_json(claim) }
    end

    def claim_json(claim, admin: false)
      json = {id: claim.public_id, status: claim.status, contribution_type: claim.contribution_type, contribution_ref: claim.contribution_ref,
              activities: claim.activities, validated_activities: claim.validated_activities, quoted_units: claim.quoted_units,
              approved_units: claim.approved_units, policy_version: claim.policy_version, created_at: claim.created_at.utc.iso8601,
              validated_at: claim.validated_at&.utc&.iso8601, issued_at: claim.issued_at&.utc&.iso8601, rejected_at: claim.rejected_at&.utc&.iso8601,
              rejection_reason: claim.rejection_reason, reversed_at: claim.reversed_at&.utc&.iso8601}
      return json unless admin
      json.merge(user_id: claim.user_id, suspicion_flags: claim.suspicion_flags, reviewer_id: claim.reviewer_id, submitted_honor_id: claim.submitted_honor_id,
        validated_honor_id: claim.validated_honor_id, issued_honor_id: claim.issued_honor_id, reversed_units: claim.reversed_units, reversal_reason: claim.reversal_reason)
    end
  end
end
