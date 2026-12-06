module Admin
  # Support Admin › Feedback triage (BAIE phases 22 and 27): developer-only. Admin::BaseController answers 404 to
  # everyone who is not listed in BILLIE_ADMIN_OWNER_IDS, and Feedback::Flag gates it like the public endpoints.
  # Report text is untrusted data and is only rendered escaped. Every view and action is logged as an access audit.
  class FeedbackTriageController < BaseController
    STATUSES = %w[submitted triaged validated rejected resolved].freeze
    before_action { head :not_found unless Feedback::Flag.enabled? }
    before_action :find_report, except: :index

    def index
      @status = STATUSES.include?(params[:status]) ? params[:status] : "submitted"
      @reports = Feedback::Report.where(status: @status).includes(:events).order(created_at: :asc).limit(100)
      @by_status = Feedback::Report.group(:status).count
      @by_cause = Feedback::Report.where.not(status: "withdrawn").group(:root_cause).count
      @clusters = Feedback::Report.where.not(status: "withdrawn").group(:cluster_key).order(Arel.sql("COUNT(*) DESC")).limit(10).count
      @by_tier = Feedback::Report.where(diagnostics_consent: true).group(Arel.sql("diagnostics ->> 'tier'")).count
      audit("viewed", status: @status)
      respond_to do |format|
        format.html
        format.json { render json: {by_status: @by_status, by_cause: @by_cause, clusters: @clusters, by_tier: @by_tier, reports: @reports.map { |r| triage_json(r) }} }
      end
    end

    def triage = act { Feedback::Lifecycle.triage!(@report, reviewer: current_user, reason: params[:reason]) }

    def validate
      act do
        Feedback::Lifecycle.validate!(@report, reviewer: current_user, useful: Array(params[:useful]).map(&:to_s),
          reproducible: params.key?(:reproducible) ? ActiveModel::Type::Boolean.new.cast(params[:reproducible]) : nil,
          root_cause: params[:root_cause].presence, reason: params[:reason])
      end
    end

    def reject = act { Feedback::Lifecycle.reject!(@report, reviewer: current_user, reason: params[:reason]) }
    def resolve = act { Feedback::Lifecycle.resolve!(@report, reviewer: current_user, reason: params[:reason]) }

    private

    def find_report
      @report = Feedback::Report.find(params[:id])
    end

    def act
      yield
      audit(action_name, report: @report.id)
      respond_to do |format|
        format.html { redirect_to admin_feedback_triage_path(status: @report.status), notice: t("billie.feedback.admin.saved"), status: :see_other }
        format.json { render json: triage_json(@report.reload) }
      end
    rescue Feedback::Lifecycle::InvalidTransition
      respond_to do |format|
        format.html { redirect_to admin_feedback_triage_path, alert: t("billie.feedback.admin.invalid_transition"), status: :see_other }
        format.json { render json: {error: "invalid_transition", status: @report.reload.status}, status: :conflict }
      end
    end

    def triage_json(report)
      {id: report.id, status: report.status, surface: report.surface, kind: report.kind, failure_type: report.failure_type,
       root_cause: report.root_cause, severity: report.severity, cluster_key: report.cluster_key, reproducible: report.reproducible,
       reward_eligible: report.reward_eligible, reward_status: report.reward_status, reward_claim: report.reward_claim_ref, quoted: report.reward_quote&.dig("items")&.keys,
       quality_score: report.quality_score, quality_flags: report.quality_flags, correction_scope: report.correction_scope, global_outcome: report.global_outcome,
       diagnostics: report.diagnostics_consent ? report.diagnostics : nil, created_at: report.created_at.iso8601}
    end

    def audit(action, **data)
      Rails.logger.info("[admin_audit] feedback_triage #{action} by user #{current_user.id} #{data.to_json}")
    end
  end
end
