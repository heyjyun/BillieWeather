module BillieCredits
  # Contribution reward claims (phases 32 and 38): pending -> validated -> issued, or rejected / reversed.
  # Contract: docs/architecture/billie-credits-api.md ("reward-claim/1").
  #
  # Founding Member eligibility is checked from current database state at submission, validation and
  # issuance, each time while holding the membership grant's row lock (lock order: membership grant ->
  # wallet -> grants). Every decision, allowed or denied, is written to billie_credit_audit_events with
  # the grant id it saw. Ordinary users raise Errors::Ineligible: a feedback intake must still accept
  # their ordinary feedback and simply not create a claim. Credits already issued are kept when
  # membership ends (rewards.v1.json membership_change.issued_credits = "preserve"); open claims are held
  # ("hold": they cannot be validated or issued until membership returns) or rejected ("reject").
  module RewardClaims
    REF = /\A[A-Za-z0-9:_.\-]{1,120}\z/

    module_function

    # Entry point for the feedback / Answer & Earn intake. Idempotent per (user, contribution_type,
    # contribution_ref): the same activities return the existing claim; different ones raise Conflict.
    # `content_digest` is an optional content-free fingerprint (e.g. SHA-256 of normalized text) used
    # for duplicate detection; never pass the content itself.
    def submit!(user:, contribution_ref:, activities:, policy_version:, contribution_type: "answer_and_earn", content_digest: nil)
      Feature.require!
      activities = validate_activities!(activities)
      contribution_ref = contribution_ref.to_s
      raise Errors::Invalid, "invalid contribution_ref" unless contribution_ref.match?(REF)
      raise Errors::Invalid, "invalid contribution_type" unless RewardClaim::CONTRIBUTION_TYPES.include?(contribution_type.to_s)
      raise Errors::PolicyMismatch, "reward policy is #{RewardPolicy.version}" unless policy_version.to_s == RewardPolicy.version
      raise Errors::Invalid, "invalid content_digest" unless content_digest.nil? || content_digest.to_s.match?(/\A[a-f0-9]{64}\z/)

      membership!(user, action: "claim.submit") do |honor|
        existing = RewardClaim.find_by(user_id: user.id, contribution_type: contribution_type.to_s, contribution_ref: contribution_ref)
        if existing
          raise Errors::Conflict, "contribution already claimed with other activities" unless existing.activities.sort == activities.sort
          next existing
        end
        enforce_rate_limits!(user)
        duplicate_key = content_digest && Digest::SHA256.hexdigest("#{user.id}:#{content_digest}")
        flags = suspicion_flags(user, activities)
        window = Policy.limit("duplicate_window_days").to_i.days
        if duplicate_key && RewardClaim.where(user_id: user.id, duplicate_key: duplicate_key).where.not(status: "rejected").where(created_at: Time.current - window..).exists?
          # duplicates.handling: "reject" refuses it; "review" keeps it, flagged, for manual review only.
          raise Errors::Duplicate, "duplicate contribution" unless Policy.duplicate_handling == "review"
          flags << "duplicate"
          duplicate_key = nil
        end
        claim = RewardClaim.create!(user: user, contribution_type: contribution_type.to_s, contribution_ref: contribution_ref, duplicate_key: duplicate_key,
          policy_version: RewardPolicy.version, activities: activities, quoted_units: RewardPolicy.calculate(activities)[:potential],
          suspicion_flags: flags, submitted_honor_id: honor.id)
        audit("claim.submit", "allowed", user: user, honor: honor, subject: claim, details: {quoted_units: claim.quoted_units, flags: claim.suspicion_flags})
        auto_settle(claim, honor)
      end
    rescue ActiveRecord::RecordNotUnique
      # Two identical submissions raced past the lookup: the unique index decides, the loser replays.
      RewardClaim.find_by(user_id: user.id, contribution_type: contribution_type.to_s, contribution_ref: contribution_ref) or raise Errors::Duplicate, "duplicate contribution"
    end

    # Developer review: approve a verified subset of the claimed activities. Price is recomputed by the
    # server from the policy; caller-invented amounts are impossible.
    # `quality_adjustment_percent` (policy quality_adjustment range) scales the price for contribution
    # quality and usefulness; it never depends on how much a member wrote or disclosed.
    def validate!(claim:, reviewer:, activities: nil, quality_adjustment_percent: 0)
      quality = Integer(quality_adjustment_percent.to_s, 10, exception: false)
      low, high = Policy.quality_range
      raise Errors::Invalid, "quality adjustment must be within #{low}..#{high}" unless quality&.between?(low, high)
      review!(claim, reviewer, "claim.validate") do |locked, honor|
        raise Errors::InvalidTransition, "claim is #{locked.status}" unless locked.status == "pending"
        verified = activities.nil? ? locked.activities : validate_activities!(activities)
        raise Errors::Invalid, "verified activities must come from the claim" unless (verified - locked.activities).empty?
        record_validation!(locked, honor, verified, reviewer: reviewer, mode: "manual", quality: quality)
      end
    end

    # Issue a validated claim as one contribution grant (idempotency key "reward-claim:<claim id>", and a
    # unique grant per claim). A zero-unit approval is recorded as issued without a grant line.
    def issue!(claim:, actor:)
      review!(claim, actor, "claim.issue") do |locked, honor|
        next locked if locked.status == "issued"
        raise Errors::InvalidTransition, "claim is #{locked.status}" unless locked.status == "validated"
        enforce_issue_caps!(locked)
        record_issue!(locked, honor, actor)
      end
    end

    # Automated settlement (policy settlement.mode = "automated"): a clean claim of low-risk activities
    # within auto_settle_max_units and the caps is validated and issued at submission, under the same
    # membership lock. Anything else waits in the manual review queue.
    def auto_settle(claim, honor)
      rules = Policy.settlement
      return claim unless rules["mode"] == "automated" && claim.suspicion_flags.empty?
      return claim unless (claim.activities - Array(rules["auto_settle_activities"])).empty? && claim.quoted_units <= rules["auto_settle_max_units"].to_i
      locked = RewardClaim.lock.find(claim.id)
      record_validation!(locked, honor, locked.activities, reviewer: nil, mode: "automated", quality: 0)
      return locked unless within_caps?(locked)
      record_issue!(locked, honor, nil)
    end

    def record_validation!(locked, honor, verified, reviewer:, mode:, quality:)
      units = [RewardPolicy.calculate(verified, quality_adjustment_percent: quality)[:potential], Policy.limit("per_claim_max_units").to_i].min
      locked.update!(status: "validated", validated_activities: verified, approved_units: units, reviewer: reviewer, review_mode: mode,
        quality_adjustment_percent: quality, validated_honor_id: honor.id, validated_at: Time.current)
      audit("claim.validate", "allowed", user: locked.user, actor: reviewer, honor: honor, subject: locked, details: {approved_units: units, mode: mode, quality: quality})
      locked
    end

    def record_issue!(locked, honor, actor)
      if locked.approved_units.positive?
        result = Accounting.create_grant!(user: locked.user, source: "contribution", units: locked.approved_units, idempotency_key: "reward-claim:#{locked.public_id}",
          actor: actor, reward_claim: locked, provenance_type: locked.contribution_type, provenance_ref: locked.contribution_ref, policy_version: locked.policy_version)
        grant = Grant.find_by!(public_id: result.fetch("grant_id"))
      end
      locked.update!(status: "issued", issued_at: Time.current, issued_honor_id: honor.id, grant_id: grant&.id)
      audit("claim.issue", "allowed", user: locked.user, actor: actor, honor: honor, subject: locked, details: {units: locked.approved_units, mode: locked.review_mode})
      locked
    end

    def reject!(claim:, reviewer:, reason:)
      developer!(reviewer, claim, "claim.reject")
      RewardClaim.transaction do
        locked = RewardClaim.lock.find(claim.id)
        next locked if locked.status == "rejected"
        raise Errors::InvalidTransition, "claim is #{locked.status}" unless locked.open?
        locked.update!(status: "rejected", rejected_at: Time.current, rejection_reason: reason.to_s.first(500), reviewer: reviewer)
        audit("claim.reject", "recorded", user: locked.user, actor: reviewer, subject: locked, reason: reason)
        locked
      end
    end

    # Reverse an issued reward (fraud, mistaken review). Unspent units of its grant are revoked; units the
    # member already spent stay spent and are reported. Membership is not required to reverse.
    def reverse!(claim:, reviewer:, reason:)
      developer!(reviewer, claim, "claim.reverse")
      raise Errors::Invalid, "reason required" if reason.to_s.strip.empty?
      RewardClaim.transaction do
        locked = RewardClaim.lock.find(claim.id)
        next locked if locked.status == "reversed"
        raise Errors::InvalidTransition, "claim is #{locked.status}" unless locked.status == "issued"
        revoked = 0
        if locked.grant
          result = Accounting.revoke_grant!(user: locked.user, grant_id: locked.grant.public_id, idempotency_key: "reverse-claim:#{locked.public_id}", actor: reviewer, reason: reason.to_s.first(200))
          revoked = result.fetch("revoked_units")
        end
        locked.update!(status: "reversed", reversed_at: Time.current, reversed_by_id: reviewer.id, reversal_reason: reason.to_s.first(500), reversed_units: revoked)
        audit("claim.reverse", "recorded", user: locked.user, actor: reviewer, subject: locked, reason: reason, details: {revoked_units: revoked, spent_units: locked.approved_units.to_i - revoked})
        locked
      end
    end

    # Called after a membership grant changes (Community::Honor callbacks). Records the change; with
    # membership_change.open_claims = "reject", open claims of a member who lost eligibility are rejected.
    # Issued credits are never touched (membership_change.issued_credits = "preserve").
    def membership_changed!(honor)
      return unless honor.kind == "founding_member"
      action = honor.revoked_at ? "membership.revoked" : "membership.granted"
      audit(action, "recorded", user: honor.user, actor: honor.revoked_by || honor.granted_by, honor: honor, reason: honor.revoke_reason)
      return unless honor.revoked_at && Policy.membership_change("open_claims") == "reject"
      return if Community::MembershipEntitlements.contribution_rewards?(honor.user)
      RewardClaim.open.where(user_id: honor.user_id).find_each do |claim|
        claim.update!(status: "rejected", rejected_at: Time.current, rejection_reason: "membership_ended")
        audit("claim.reject", "recorded", user: honor.user, honor: honor, subject: claim, reason: "membership_ended")
      end
    end

    # --- internals -------------------------------------------------------------------------------

    def review!(claim, actor, action)
      Feature.require!
      developer!(actor, claim, action)
      membership!(claim.user, action: action, actor: actor, subject: claim) do |honor|
        yield RewardClaim.lock.find(claim.id), honor
      end
    end

    def developer!(actor, claim, action)
      unless actor&.developer?
        audit(action, "denied", user: claim.user, actor: actor, subject: claim, reason: "not_developer")
        raise Errors::Forbidden, "developer only"
      end
      return if Policy.allow_self_review? || actor.id != claim.user_id
      audit(action, "denied", user: claim.user, actor: actor, subject: claim, reason: "self_review")
      raise Errors::Forbidden, "a reviewer cannot review their own claim"
    end

    # Runs the block while holding the active Founding Member grant row lock. Every refusal (not a
    # member, rate limit, duplicate, cap) is audited here, after its transaction has rolled back, so the
    # denial record survives.
    def membership!(user, action:, actor: nil, subject: nil, &block)
      Community::MembershipEntitlements.with_contribution_reward!(user, &block)
    rescue Community::MembershipEntitlements::Ineligible
      audit(action, "denied", user: user, actor: actor, subject: subject, reason: "not_founding_member")
      raise Errors::Ineligible, "contribution rewards are exclusive to Founding Members"
    rescue Errors::Base => error
      audit(action, "denied", user: user, actor: actor, subject: subject, reason: error.code) unless error.is_a?(Errors::Conflict) || error.is_a?(Errors::Invalid)
      raise
    end

    def validate_activities!(activities)
      raise Errors::Invalid, "activities must be a list" unless activities.is_a?(Array)
      list = activities.map(&:to_s).uniq
      raise Errors::Invalid, "too many activities" if list.size > Policy.limit("max_activities_per_claim").to_i
      raise Errors::Invalid, "unknown activity" unless list.all? { |activity| RewardPolicy.activity?(activity) }
      list
    end

    def enforce_rate_limits!(user)
      scope = RewardClaim.where(user_id: user.id)
      hour = scope.where(created_at: 1.hour.ago..).count
      day = scope.where(created_at: 1.day.ago..).count
      return if hour < Policy.limit("submissions_per_hour").to_i && day < Policy.limit("submissions_per_day").to_i
      raise Errors::RateLimited, "too many reward claims"
    end

    def within_caps?(claim)
      issued = Grant.joins(:wallet).where(billie_credit_wallets: {user_id: claim.user_id}, source: "contribution")
      today = issued.where(created_at: 1.day.ago..).sum(:units)
      month = issued.where(created_at: 30.days.ago..).sum(:units)
      today + claim.approved_units <= Policy.limit("daily_issued_units").to_i && month + claim.approved_units <= Policy.limit("monthly_issued_units").to_i
    end

    def enforce_issue_caps!(claim)
      return if within_caps?(claim)
      raise Errors::CapReached, "contribution credit cap reached"
    end

    # Signals for manual review; they never change an amount on their own.
    def suspicion_flags(user, activities)
      flags = []
      recent = RewardClaim.where(user_id: user.id, created_at: 1.day.ago..)
      flags << "burst" if recent.count + 1 >= Policy.limit("suspicious_daily_claims").to_i
      flags << "repetitive" if recent.to_a.count { |claim| claim.activities.sort == activities.sort } + 1 >= Policy.limit("suspicious_repeat_activity_sets").to_i
      flags
    end

    def audit(action, decision, user:, actor: nil, reason: nil, honor: nil, subject: nil, details: {})
      AuditEvent.record!(action: action, decision: decision, user: user, actor: actor, reason: reason, honor: honor, subject: subject,
        policy_version: RewardPolicy.version, details: details)
    end

    private_class_method :review!, :developer!, :membership!, :validate_activities!, :enforce_rate_limits!, :enforce_issue_caps!, :within_caps?, :auto_settle, :record_validation!, :record_issue!, :suspicion_flags, :audit
  end
end
