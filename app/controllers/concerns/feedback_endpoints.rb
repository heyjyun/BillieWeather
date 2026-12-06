# Universal Feedback System endpoints (contract feedback/1, docs/architecture/universal-feedback.md), shared by
# the website (Finance::FeedbackReportsController, session + CSRF) and the apps
# (ClientApi::V1::FeedbackReportsController, bearer token). Every endpoint answers 404 while Feedback::Flag is off,
# and only ever reaches the signed-in person's own reports and AI responses (404 for anyone else's).
module FeedbackEndpoints
  extend ActiveSupport::Concern

  MAX_JSON = 64.kilobytes
  MAX_MULTIPART = 16.megabytes

  included do
    before_action { head :not_found unless Feedback::Flag.enabled? }
    before_action { response.headers["Cache-Control"] = "no-store, private" }
  end

  def preview
    render json: Feedback::Submission.preview(feedback_user, surface: params[:surface].to_s, subject_id: params[:subject_id].to_s,
      failure_type: params[:failure_type].presence)
  rescue ActiveRecord::RecordNotFound
    head :not_found
  end

  def index
    reports = Feedback::Report.owned_by(feedback_user).includes(:events, attachments_attachments: :blob).order(created_at: :desc).limit(50)
    eligible = Feedback::Rewards.eligible?(feedback_user)
    shown = eligible || reports.any?(&:reward_eligible)
    render json: {reports: reports.map { |report| report.owner_json(rewards: true) }, rewards: eligible ? Feedback::Submission.reward_menu : nil,
                  founding_member: eligible, copy: Feedback::Copy.for(rewards: shown)}
  end

  def create
    limit = (request.content_mime_type&.symbol == :multipart_form) ? MAX_MULTIPART : MAX_JSON
    return render(json: {error: "too_large"}, status: :content_too_large) if request.content_length.to_i > limit
    return render(json: {error: "demo"}, status: :forbidden) if feedback_user.demo?
    files = Array(params[:attachments]).select { |file| file.is_a?(ActionDispatch::Http::UploadedFile) }
    report, duplicate = Feedback::Submission.new(feedback_user, submission_params, attachments: files).client(feedback_client).call
    render json: {report: report.owner_json(rewards: true), duplicate: duplicate}, status: duplicate ? :ok : :created
  rescue ActiveRecord::RecordNotFound
    head :not_found
  rescue Feedback::Submission::DiagnosticsChanged
    render json: {error: "diagnostics_changed"}, status: :conflict
  rescue Feedback::Submission::Invalid, ActiveRecord::RecordInvalid => error
    render json: {error: "invalid", field: error.is_a?(Feedback::Submission::Invalid) ? error.message : error.record.errors.attribute_names.first}, status: :unprocessable_entity
  end

  def withdraw
    report = Feedback::Report.owned_by(feedback_user).find(params[:id])
    Feedback::Lifecycle.withdraw!(report, user: feedback_user)
    render json: {report: report.reload.owner_json(rewards: true)}
  rescue ActiveRecord::RecordNotFound
    head :not_found
  end

  def destroy
    report = Feedback::Report.owned_by(feedback_user).find(params[:id])
    Feedback::Lifecycle.delete!(report, user: feedback_user)
    render json: {deleted: true}
  rescue ActiveRecord::RecordNotFound
    head :not_found
  end

  private

  def submission_params
    raw = params.to_unsafe_h.slice(*Feedback::Submission::FIELDS)
    raw["answers"] = raw["answers"].to_h if raw["answers"].respond_to?(:to_h) && !raw["answers"].is_a?(String)
    raw
  end
end
