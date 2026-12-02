module Tax
  # Tax Advisor foundation: advisors the person adds, explicit scoped access grants with expiry and
  # revocation, review requests with recorded feedback, and an audit trail.
  #
  # What does NOT exist yet, and is shown as unavailable rather than simulated: advisor accounts and sign-in,
  # sending invitations, live shared views, and any verification of licences. An advisor is always
  # "unverified" (BillieWeather has no licence-verification service). Sharing today means the person
  # downloads a package limited to an active grant's scopes and years and sends it themselves; every such
  # download is audited and refused once the grant is revoked or expired.
  module Advisors
    ROLES = %w[cpa enrolled_agent tax_attorney accountant bookkeeper other].freeze
    REVIEW_STATUSES = %w[open shared_with_advisor feedback_received completed cancelled].freeze
    MAX_GRANT_DAYS = 365

    class Refused < StandardError; end

    module_function

    def add!(workspace, name:, email:, firm:, role:, now: Time.current)
      name = name.to_s.strip.first(80)
      raise ArgumentError, "name" if name.empty?
      raise ArgumentError, "role" unless ROLES.include?(role.to_s)
      email = email.to_s.strip.downcase.first(120).presence
      raise ArgumentError, "email" if email && !email.match?(URI::MailTo::EMAIL_REGEXP)
      row = {"id" => Workspace.new_id, "name" => name, "email" => email, "firm" => firm.to_s.strip.first(80).presence, "role" => role.to_s,
             "verification" => "unverified", "created_at" => now.utc.iso8601}.compact
      workspace.advisors << row
      workspace.audit!("advisor_added", {"advisor" => row["id"]}, now: now)
      row
    end

    def remove!(workspace, advisor_id, now: Time.current)
      advisor = workspace.find("advisors", advisor_id) or raise ActiveRecord::RecordNotFound
      advisor["removed_at"] = now.utc.iso8601
      workspace.grants.each { |grant| grant["revoked_at"] ||= now.utc.iso8601 if grant["advisor_id"] == advisor_id }
      workspace.audit!("advisor_removed", {"advisor" => advisor_id}, now: now)
      advisor
    end

    def active_advisors(workspace) = workspace.advisors.reject { |row| row["removed_at"] }

    def grant!(workspace, advisor_id:, scopes:, tax_years:, days:, consent:, subject_id:, now: Time.current)
      raise Refused, "consent_required" unless consent
      advisor = workspace.find("advisors", advisor_id)
      raise ActiveRecord::RecordNotFound unless advisor && !advisor["removed_at"]
      scopes = Workpaper::SCOPES & Array(scopes)
      years = Array(tax_years).map(&:to_i).select { |year| year.between?(2000, 2100) }.uniq
      days = days.to_i
      raise ArgumentError, "scopes" if scopes.empty?
      raise ArgumentError, "years" if years.empty?
      raise ArgumentError, "days" unless days.between?(1, MAX_GRANT_DAYS)
      row = {"id" => Workspace.new_id, "advisor_id" => advisor_id, "subject_id" => subject_id, "scopes" => scopes, "tax_years" => years.sort,
             "created_at" => now.utc.iso8601, "consent_at" => now.utc.iso8601, "expires_at" => (now + days.days).utc.iso8601}
      workspace.grants << row
      workspace.audit!("access_granted", {"grant" => row["id"], "advisor" => advisor_id, "scopes" => scopes, "tax_years" => years, "expires_at" => row["expires_at"]}, now: now)
      row
    end

    def revoke!(workspace, grant_id, now: Time.current)
      grant = workspace.find("grants", grant_id) or raise ActiveRecord::RecordNotFound
      grant["revoked_at"] ||= now.utc.iso8601
      workspace.audit!("access_revoked", {"grant" => grant_id}, now: now)
      grant
    end

    def state(grant, now: Time.current)
      return "revoked" if grant["revoked_at"]
      return "expired" if Time.iso8601(grant["expires_at"]) <= now
      "active"
    end

    # The grant that allows exporting this subject/year, or Refused.
    def authorize_export!(workspace, grant_id, subject_id:, tax_year:, now: Time.current)
      grant = workspace.find("grants", grant_id) or raise ActiveRecord::RecordNotFound
      raise Refused, state(grant, now: now) unless state(grant, now: now) == "active"
      raise Refused, "subject" unless grant["subject_id"] == subject_id
      raise Refused, "year" unless grant["tax_years"].include?(tax_year.to_i)
      grant
    end

    def request_review!(workspace, advisor_id:, subject_id:, tax_year:, topic:, now: Time.current)
      advisor = workspace.find("advisors", advisor_id)
      raise ActiveRecord::RecordNotFound unless advisor && !advisor["removed_at"]
      topic = topic.to_s.strip.first(200)
      raise ArgumentError, "topic" if topic.empty?
      row = {"id" => Workspace.new_id, "advisor_id" => advisor_id, "subject_id" => subject_id, "tax_year" => tax_year.to_i, "topic" => topic,
             "status" => "open", "notes" => [], "created_at" => now.utc.iso8601}
      workspace.reviews << row
      workspace.audit!("review_requested", {"review" => row["id"], "advisor" => advisor_id}, now: now)
      row
    end

    # Records a status change and, optionally, a note. Advisor feedback is recorded by the person (there is no
    # advisor sign-in), and is labelled that way.
    def update_review!(workspace, review_id, status:, note: nil, author: "you", now: Time.current)
      review = workspace.find("reviews", review_id) or raise ActiveRecord::RecordNotFound
      raise ArgumentError, "status" unless REVIEW_STATUSES.include?(status.to_s)
      raise ArgumentError, "author" unless %w[you advisor_recorded_by_you].include?(author.to_s)
      review["status"] = status.to_s
      review["notes"] << {"at" => now.utc.iso8601, "author" => author.to_s, "body" => note.to_s.strip.first(1000)} if note.to_s.strip.present?
      review["updated_at"] = now.utc.iso8601
      workspace.audit!("review_updated", {"review" => review_id, "status" => status.to_s}, now: now)
      review
    end

    ADVISOR_ACTIONS = %w[advisor_added advisor_removed access_granted access_revoked advisor_package_exported review_requested review_updated].freeze

    def audit_trail(workspace) = workspace.audit.select { |event| ADVISOR_ACTIONS.include?(event["action"]) }.reverse
  end
end
