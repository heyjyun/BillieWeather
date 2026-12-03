module Finance
  # AI Insight 2.0 Learning Center (docs/architecture/ai-insight-2-contract.md §7): read model from
  # Finance::LearningCenter.overview, plus the one mutation that service exposes deliberately — reject.
  # There is no "confirm" action: a pending candidate only becomes confirmed knowledge after 3
  # independent pieces of the person's own evidence, by design (see LearningCenter's own comment), so a
  # single UI click can't force activation any more than a single rating can.
  class InsightLearningController < BaseController
    rate_limit to: 30, within: 1.minute, by: -> { current_user.id }, only: [:reject_candidate]

    def show
      render json: LearningCenter.overview(current_user)
    end

    def reject_candidate
      match_key = params[:match_key].to_s
      return render json: {error: "match_key_required"}, status: :unprocessable_entity if match_key.blank?
      LearningCenter.reject_candidate(current_user, match_key)
      render json: LearningCenter.overview(current_user)
    end
  end
end
