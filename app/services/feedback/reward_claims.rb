module Feedback
  # Bridge to the Billie Credits reward-claim API (contract reward-claim/1, docs/architecture/billie-credits-api.md,
  # owned by the credits lane). This lane never writes a ledger and never prices anything:
  #   submit    after the report is committed, for an eligible Founding Member who opted in, creates the claim
  #             (BillieCredits::RewardClaims.submit!). The credits policy may settle it automatically.
  #   validate  when a developer validates the report, validates the verified subset and issues it.
  #   reject    when a developer rejects the report, rejects the open claim.
  # BillieCredits re-checks Founding Member eligibility under the grant row lock at each step. Every
  # BillieCredits::Errors::* is caught: a reward problem never fails or rolls back the feedback itself.
  module RewardClaims
    CLAIM_STATUS = {"pending" => "claimed", "validated" => "claimed", "issued" => "issued", "rejected" => "rejected", "reversed" => "rejected"}.freeze
    ERROR_STATUS = {"ineligible" => "ineligible", "disabled" => "quoted"}.freeze
    CONTRIBUTION_TYPE = {"issue" => "answer_and_earn", "correction" => "correct_and_earn", "teach" => "contribute_and_earn"}.freeze

    module_function

    def api = BillieCredits::RewardClaims

    def submit(report)
      return report.reward_status unless report.reward_eligible && report.reward_status == "quoted"
      claim = api.submit!(user: report.user, contribution_ref: "feedback_report:#{report.id}", activities: report.reward_quote.fetch("items").keys,
        policy_version: report.reward_quote.fetch("version"), contribution_type: CONTRIBUTION_TYPE.fetch(report.kind, "answer_and_earn"),
        content_digest: content_digest(report))
      record(report, CLAIM_STATUS.fetch(claim.status.to_s, "claimed"), claim.id)
    rescue BillieCredits::Errors::Base => error
      failure(report, error)
    end

    def validate(report, reviewer:, activities:)
      claim = open_claim(report)
      return report.reward_status unless claim && reviewer
      verified = activities & claim.activities
      claim = api.validate!(claim: claim, reviewer: reviewer, activities: verified.presence || claim.activities.first(1))
      claim = api.issue!(claim: claim, actor: reviewer)
      record(report, CLAIM_STATUS.fetch(claim.status.to_s, "claimed"), claim.id)
    rescue BillieCredits::Errors::Base => error
      failure(report, error)
    end

    def reject(report, reviewer:, reason:)
      claim = open_claim(report)
      return report.reward_status unless claim && reviewer
      api.reject!(claim: claim, reviewer: reviewer, reason: reason.presence || "feedback_rejected")
      record(report, "rejected", claim.id)
    rescue BillieCredits::Errors::Base => error
      failure(report, error)
    end

    def open_claim(report)
      return nil if report.reward_claim_ref.blank?
      BillieCredits::RewardClaim.where(user_id: report.user_id).find_by(id: report.reward_claim_ref)&.then { |claim| claim.open? ? claim : nil }
    end

    def record(report, status, claim_id)
      report.update_columns(reward_status: status, reward_claim_ref: claim_id.to_s.first(80), updated_at: Time.current)
      status
    end

    def failure(report, error)
      Rails.logger.info("[feedback] reward claim for report #{report.id} not accepted: #{error.code}")
      report.update_columns(reward_status: ERROR_STATUS.fetch(error.code, "rejected"), updated_at: Time.current)
      report.reward_status
    end

    # Content-free fingerprint for the credits lane's duplicate detection: normalized text plus the subject.
    def content_digest(report)
      Digest::SHA256.hexdigest([report.surface, report.subject_ref, report.failure_type, report.description.to_s.squish.downcase,
        report.expected_behavior.to_s.squish.downcase, report.corrections.to_h.sort.to_s].join("\n"))
    end
  end
end
