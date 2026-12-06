module Feedback
  # Status changes of a report: submitted → triaged → validated | rejected; validated → resolved; the owner can
  # withdraw at any point or delete the report entirely. Each change locks the report row, so a validation racing
  # a withdrawal (or a second validation) sees the committed state and fails instead of double-processing.
  module Lifecycle
    class InvalidTransition < StandardError; end
    REASON = /\A[a-z0-9_]{1,60}\z/

    module_function

    def transition!(report, to, actor:, actor_id: nil, reason: nil)
      from = report.status
      raise InvalidTransition, "#{from} → #{to}" unless Report::TRANSITIONS.fetch(from).include?(to)
      report.update!(status: to)
      report.events.create!(from_status: from, to_status: to, actor: actor, actor_id: actor_id,
        reason: reason.to_s.match?(REASON) ? reason.to_s : nil, created_at: Time.current)
    end

    def triage!(report, reviewer:, reason: nil)
      report.with_lock { transition!(report, "triaged", actor: "reviewer", actor_id: reviewer.id, reason: reason) }
      report
    end

    # useful: quoted activities the reviewer verified as useful (passed to the credits claim as the verified subset).
    # reviewer nil means automated review (Feedback::AutoReview), recorded as actor "system".
    def validate!(report, reviewer:, useful: [], reproducible: nil, root_cause: nil, reason: nil)
      report.with_lock do
        transition!(report, "validated", actor: reviewer ? "reviewer" : "system", actor_id: reviewer&.id, reason: reason)
        report.update!(reviewed_by_id: reviewer&.id, reviewed_at: Time.current, reproducible: reproducible.nil? ? report.reproducible : reproducible,
          root_cause: Report::ROOT_CAUSES.include?(root_cause.to_s) ? root_cause.to_s : report.root_cause)
        report.update!(global_outcome: Signals.emit_global!(report))
      end
      # Outside the report lock: the credits lane takes its own locks, and a reward failure never undoes validation.
      RewardClaims.validate(report, reviewer: reviewer, activities: Rewards.verified_activities(report, useful: useful)) if reviewer
      report
    end

    def reject!(report, reviewer:, reason: nil)
      report.with_lock do
        transition!(report, "rejected", actor: "reviewer", actor_id: reviewer.id, reason: reason)
        report.update!(reviewed_by_id: reviewer.id, reviewed_at: Time.current)
      end
      report.reward_eligible ? RewardClaims.reject(report, reviewer: reviewer, reason: reason) : nil
      report
    end

    def resolve!(report, reviewer:, reason: nil)
      report.with_lock { transition!(report, "resolved", actor: "reviewer", actor_id: reviewer.id, reason: reason) }
      report
    end

    # Withdrawal keeps a content-free shell (status history) and erases everything the person contributed:
    # text, answers, corrections, diagnostics, attachments and the learning signal. Repeating it is safe.
    # Credits already issued follow the credit policy (they are not reversed here).
    def withdraw!(report, user:)
      report.with_lock do
        next if report.withdrawn?
        transition!(report, "withdrawn", actor: "user", actor_id: user.id)
        Signals.retract!(report, "withdrawn")
        report.erase_attachments!
        reward = withdraw_reward(report)
        report.update!(withdrawn_at: Time.current, description: nil, expected_behavior: nil, answers: {}, corrections: {},
          diagnostics: nil, diagnostics_digest: nil, reward_status: reward)
      end
      report
    end

    def delete!(report, user:)
      report.with_lock do
        withdraw_reward(report)
        report.destroy!
      end
      true
    end

    # The owner cannot reject a credits claim themselves (developer-only in BillieCredits::RewardClaims). An open claim
    # is marked withdrawn here and its contribution_ref ("feedback_report:<id>") no longer resolves, so reviewers
    # see it in the credits queue as withdrawn. Issued credits are preserved by the credit policy.
    def withdraw_reward(report)
      %w[quoted claimed].include?(report.reward_status) ? "withdrawn" : report.reward_status
    end
  end
end
