module Feedback
  # Creates one report from a person's submission (contract feedback/1). Reads only the documented fields;
  # anything else a client sends (membership, reward amounts, activities, severity, root cause, owner) is ignored.
  # Returns [report, duplicate].
  class Submission
    class Invalid < StandardError; end
    class DiagnosticsChanged < StandardError; end
    CONSENT_VERSION = "feedback-consent/1"
    FIELDS = %w[surface subject_id kind rating failure_type description expected_behavior answers diagnostics_consent
      diagnostics_digest global_improvement_consent claim_reward].freeze

    def self.preview(user, surface:, subject_id:, failure_type: nil)
      subject = Subject.resolve(user, surface: surface, ref: subject_id)
      generated = QuestionGenerator.for(user, subject, failure_type: failure_type)
      rewards = !subject.mandatory_clarification? && Rewards.eligible?(user)
      {surface: subject.surface, subject_id: subject.ref, **generated, mandatory_clarification: subject.mandatory_clarification?,
       diagnostics: subject.diagnostics, diagnostics_digest: Diagnostics.digest(subject.diagnostics), consent_version: CONSENT_VERSION,
       attachments: {max: Report::MAX_ATTACHMENTS, types: Report::ATTACHMENT_TYPES, max_bytes: Report::MAX_ATTACHMENT_BYTES},
       rewards: rewards ? reward_menu : nil, copy: Copy.for(rewards: rewards),
       reward_invitation: rewards && surface.to_s == "command" && BillieCommand::ContributionQuestions.eligible_for_invitation?(BillieCommand::FeedbackDiagnostics.preview(user, subject.ref))}
    end

    # Per-activity potential amounts shown to eligible members before submission (configurable, unapproved: D04).
    def self.reward_menu
      {policy_version: Rewards.policy_version,
       activities: Rewards.amounts.slice(*Rewards::SUBMISSION_ACTIVITIES)}
    end

    def initialize(user, params, attachments: [])
      @user = user
      @params = params.to_h.slice(*FIELDS)
      @files = Array(attachments).first(Report::MAX_ATTACHMENTS + 1)
    end

    def call
      subject = Subject.resolve(@user, surface: @params["surface"], ref: @params["subject_id"])
      kind = string("kind") || "issue"
      raise Invalid, "kind" unless Report::KINDS.include?(kind)
      rating = string("rating")
      raise Invalid, "rating" if rating && !Report::RATINGS.include?(rating)
      raise Invalid, "rating" if kind == "rating" && rating.nil?
      failure = string("failure_type")
      raise Invalid, "failure_type" if failure && !Report::FAILURE_TYPES.include?(failure)
      failure ||= subject.suspected_failure unless kind == "rating"
      diagnostics_consent = @params["diagnostics_consent"] == true || @params["diagnostics_consent"] == "true"
      if diagnostics_consent && @params["diagnostics_digest"] != Diagnostics.digest(subject.diagnostics)
        raise DiagnosticsChanged
      end

      report = Report.new(user: @user, surface: subject.surface, subject_type: subject.subject_type, subject_ref: subject.ref, kind: kind,
        rating: rating, failure_type: (kind == "rating") ? nil : failure, client: @client)
      apply_answers(report, subject, failure) unless kind == "rating"
      report.description ||= text("description")
      report.expected_behavior ||= text("expected_behavior")
      global = @params["global_improvement_consent"] == true || @params["global_improvement_consent"] == "true"
      report.assign_attributes(diagnostics_consent: diagnostics_consent, global_improvement_consent: global,
        consent_version: (diagnostics_consent || global) ? CONSENT_VERSION : nil, consented_at: (diagnostics_consent || global) ? Time.current : nil,
        diagnostics: diagnostics_consent ? subject.diagnostics.transform_keys(&:to_s) : nil,
        diagnostics_digest: diagnostics_consent ? @params["diagnostics_digest"] : nil)
      report.assign_attributes(Classifier.classify(failure_type: report.failure_type, diagnostics: report.diagnostics, rating: rating))
      report.fingerprint = fingerprint(report)
      report.correction_scope = Sanitizer.scope_for(report) unless kind == "rating"

      existing = Report.owned_by(@user).open_reports.find_by(fingerprint: report.fingerprint)
      return [refresh_rating(existing, rating), true] if existing

      @files.each { |file| report.attachments.attach(file) } unless kind == "rating"
      raise Invalid, "attachments" if report.attachments.attached? && report.attachments.size > Report::MAX_ATTACHMENTS
      # Answer & Earn is an explicit opt-in ("Submit & Earn Credits") and only ever for an eligible Founding Member.
      opted_in = @params["claim_reward"] == true || @params["claim_reward"] == "true"
      quote = opted_in ? Rewards.quote(@user, report, mandatory_clarification: subject.mandatory_clarification?) : nil
      report.assign_attributes(reward_eligible: quote.present?, reward_grant_id: quote&.dig(:grant_id),
        reward_quote: quote&.except(:grant_id)&.deep_stringify_keys, reward_status: quote ? "quoted" : "none")
      report.attachments_expire_at = Retention.expires_at if report.attachments.attached?
      Report.transaction do
        report.save!
        report.events.create!(from_status: nil, to_status: "submitted", actor: "user", actor_id: @user.id, created_at: Time.current)
        Signals.emit_personal!(report)
      end
      RewardClaims.submit(report)
      AutoReview.run!(report)
      [report, false]
    rescue ActiveRecord::RecordNotUnique
      [Report.owned_by(@user).open_reports.find_by!(fingerprint: report.fingerprint), true]
    end

    def client(value)
      @client = %w[web desktop].include?(value) ? value : nil
      self
    end

    private

    def string(key) = @params[key].is_a?(String) ? @params[key].strip.presence : nil

    def text(key)
      value = string(key)
      raise Invalid, key if value && value.length > Report::MAX_TEXT
      value
    end

    # Choice answers must be an option the generator produced for this subject; text answers are plain strings.
    def apply_answers(report, subject, failure)
      answers = @params["answers"]
      return if answers.blank?
      raise Invalid, "answers" unless answers.respond_to?(:to_h)
      answers = answers.to_h
      generated = QuestionGenerator.for(@user, subject, failure_type: failure)[:questions].index_by { |q| q[:id] }
      corrections = {}
      extra = {}
      answers.each do |id, value|
        question = generated[id.to_s] or raise Invalid, "answers"
        raise Invalid, "answers" unless value.is_a?(String) && value.length <= Report::MAX_TEXT
        next if value.strip.empty?
        if question[:type] == "choice"
          raise Invalid, "answers" unless question[:options].any? { |option| option[:value] == value }
          scope, field = question[:field].split(".", 2)
          ((scope == "corrections") ? corrections : extra)[field] = value
        else
          report[question[:field]] = value.strip
        end
      end
      report.corrections = corrections
      report.answers = extra
    end

    def refresh_rating(report, rating)
      report.update!(rating: rating) if report.kind == "rating" && rating && report.rating != rating
      report
    end

    def fingerprint(report)
      Digest::SHA256.hexdigest(["feedback/1", report.user_id, report.surface, report.subject_ref, report.kind, report.failure_type].join("|"))
    end
  end
end
