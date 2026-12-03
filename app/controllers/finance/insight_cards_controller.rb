module Finance
  # AI Insight 2.0 card API (docs/architecture/ai-insight-2-contract.md): list/detail/lifecycle events/
  # rating for the structured insight cards. Generation itself stays in InsightsController#generate;
  # this controller only reads and records feedback on cards that already exist.
  class InsightCardsController < BaseController
    rate_limit to: 60, within: 1.minute, by: -> { current_user.id }, only: [:create_event, :update_rating, :destroy_rating]

    # An event that represents the person acting on the card also advances its action_state. Never
    # "verified" here — only a verified-outcome job may write that (see Finance::Insight::OUTCOME_STATES).
    EVENT_ACTION_STATE = {
      "opened" => "reviewed", "action_initiated" => "action_initiated", "action_completed" => "action_completed",
      "action_failed" => "action_failed", "deferred" => "deferred", "dismissed" => "dismissed", "restored" => "restored"
    }.freeze

    def index
      render json: {cards: filtered_insights.first(200).map { |insight| card_json(insight) }}
    end

    def show
      render json: card_json(insight)
    end

    def create_event
      kind = params[:kind].to_s
      return render json: {error: "invalid_event_kind"}, status: :unprocessable_entity unless InsightEvent::KINDS.include?(kind)
      metadata = params[:metadata].is_a?(ActionController::Parameters) ? params[:metadata].permit!.to_h : {}
      InsightEvent.record!(insight, kind, metadata: metadata)
      # Dismissal, deferral or inactivity is never read as evidence the insight was wrong — this only
      # ever changes action_state, never outcome_state.
      insight.update!(action_state: EVENT_ACTION_STATE[kind]) if EVENT_ACTION_STATE.key?(kind)
      render json: card_json(insight.reload)
    rescue ActiveRecord::RecordInvalid => error
      render json: {error: error.message}, status: :unprocessable_entity
    end

    def update_rating
      value = {"rating" => params[:rating], "reasons" => Array(params[:reasons]), "note" => params[:note]}.compact
      state = AssistantFeedback.apply(@profile, rating_key, value, expected: params.fetch(:expected, :any))
      render json: card_json(insight, feedback: state[rating_key])
    rescue AssistantFeedback::Invalid
      render json: {error: "invalid_rating"}, status: :unprocessable_entity
    end

    def destroy_rating
      AssistantFeedback.apply(@profile, rating_key, nil)
      render json: card_json(insight, feedback: nil)
    rescue AssistantFeedback::Invalid
      render json: {error: "invalid_rating"}, status: :unprocessable_entity
    end

    private

    def insight = @insight ||= current_user.finance_insights.cards.find(params[:id])
    def rating_key = "insight_rating:#{insight.id}"

    def filtered_insights
      scope = current_user.finance_insights.cards
        .in_category(params[:category])
        .with_priority(params[:priority])
        .with_action_state(params[:action_status])
        .with_outcome_state(params[:outcome_status])
        .generated_since(parsed_time(params[:since]))
        .generated_until(parsed_time(params[:until]))
        .latest_first
      scope = scope.where.not(action_state: "dismissed") if params[:view] == "for_you"
      feedback_filter.present? ? scope.select { |row| feedback_for(row) == feedback_filter } : scope
    end

    def feedback_filter = params[:feedback].presence_in(AssistantFeedback::RATINGS)
    def parsed_time(value) = value.present? ? Time.zone.parse(value.to_s) : nil

    def feedback_for(insight) = AssistantFeedback.without_legacy(@profile.assistant_state)["insight_rating:#{insight.id}"]&.dig("rating")

    def card_json(insight, feedback: :unset)
      feedback_value = (feedback == :unset) ? AssistantFeedback.without_legacy(@profile.assistant_state)["insight_rating:#{insight.id}"] : feedback
      {
        id: insight.id.to_s, kind: insight.kind, category: insight.category, priority: insight.priority,
        content: insight.content, evidence: insight.evidence, impact: insight.impact,
        data_freshness: insight.data_freshness, generated_at: insight.generated_at,
        generation_meta: insight.generation_meta, confidence: insight.confidence_meaningful? ? insight.confidence : nil,
        action_state: insight.action_state, outcome_state: insight.outcome_state, feedback: feedback_value
      }
    end
  end
end
