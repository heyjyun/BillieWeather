module ClientApi
  module V1
    # Desktop/native mirror of Finance::InsightCardsController (docs/architecture/ai-insight-2-contract.md).
    # Same card shape and the same Finance::InsightEvent/Finance::AssistantFeedback primitives — no
    # device-specific evidence or local record identifiers accepted here, same restriction as
    # AssistantPreferencesController.
    class InsightCardsController < BaseController
      before_action :authenticate_client!
      rate_limit to: 60, within: 1.minute, by: -> { current_user.id }, only: [:create_event, :update_rating, :destroy_rating, :propose_action, :confirm_action]

      # Client-reported UI events only — see Finance::InsightCardsController for why
      # action_initiated/action_completed/action_failed/outcome_observed/outcome_verified are excluded:
      # only server-side execution tracking (Finance::InsightActionTracking) or the outcome sweep
      # (Finance::InsightOutcomes) may write those, never a client's own say-so.
      CLIENT_EVENT_KINDS = %w[displayed opened evidence_reviewed deferred dismissed restored].freeze
      METADATA_MAX_BYTES = 2.kilobytes
      EVENT_ACTION_STATE = {"opened" => "reviewed", "deferred" => "deferred", "dismissed" => "dismissed", "restored" => "restored"}.freeze

      def index
        Finance::CategorizationInsights.sync!(current_user)
        render json: {cards: filtered_insights.first(200).map { |insight| card_json(insight) }}
      end

      def show
        render json: card_json(insight)
      end

      def create_event
        kind = params[:kind].to_s
        return render json: {error: "invalid_event_kind"}, status: :unprocessable_entity unless CLIENT_EVENT_KINDS.include?(kind)
        return render json: {error: "metadata_too_large"}, status: :unprocessable_entity if params[:metadata].to_s.bytesize > METADATA_MAX_BYTES
        metadata = params[:metadata].is_a?(ActionController::Parameters) ? params[:metadata].permit!.to_h : {}
        Finance::InsightEvent.record!(insight, kind, metadata: metadata)
        insight.update!(action_state: EVENT_ACTION_STATE[kind]) if EVENT_ACTION_STATE.key?(kind)
        render json: card_json(insight.reload)
      rescue ActiveRecord::RecordInvalid => error
        render json: {error: "invalid", fields: error.record.errors.attribute_names.map(&:to_s)}, status: :unprocessable_entity
      end

      def update_rating
        value = {"rating" => params[:rating], "reasons" => Array(params[:reasons]), "note" => params[:note]}.compact
        state = Finance::AssistantFeedback.apply(profile, rating_key, value, expected: params.fetch(:expected, :any))
        render json: card_json(insight, feedback: state[rating_key])
      rescue Finance::AssistantFeedback::Invalid
        render json: {error: "invalid_rating"}, status: :unprocessable_entity
      end

      def destroy_rating
        Finance::AssistantFeedback.apply(profile, rating_key, nil)
        render json: card_json(insight, feedback: nil)
      rescue Finance::AssistantFeedback::Invalid
        render json: {error: "invalid_rating"}, status: :unprocessable_entity
      end

      # See Finance::InsightCardsController#propose_action/#confirm_action — same pipeline, same
      # truthful-event rule, same tenant-scoped insight lookup; this is the bearer-token mirror only.
      def propose_action
        steps = Finance::InsightCardPresentation.recommended_action_for(insight)&.dig(:steps)
        return render json: {error: "no_executable_action"}, status: :unprocessable_entity if steps.blank?
        gateway = BillieCommand::Gateway.new(user: current_user, urls: url_builder)
        gateway.propose(steps, label: "insight:#{insight.id}")
        events = gateway.events.log
        confirmation = events.find { |event| event[:event] == "command.confirmation_required" }
        Finance::InsightActionTracking.mark_initiated!(insight, metadata: {"execution_id" => confirmation[:execution_id]}) if confirmation
        render json: {events: events, card: card_json(insight.reload)}
      end

      def confirm_action
        execution_id = params[:execution_id].to_s
        return render json: {error: "execution_mismatch"}, status: :unprocessable_entity if execution_id.blank? || execution_id != last_execution_id
        gateway = BillieCommand::Gateway.new(user: current_user, urls: url_builder)
        gateway.confirm(execution_id, params[:token].to_s, acknowledged: params[:acknowledged] == true)
        events = gateway.events.log
        metadata = {"execution_id" => execution_id}
        if events.any? { |event| event[:event] == "command.completed" }
          Finance::InsightActionTracking.mark_completed!(insight, metadata: metadata)
        elsif events.any? { |event| event[:event] == "command.failed" }
          Finance::InsightActionTracking.mark_failed!(insight, metadata: metadata)
        end
        render json: {events: events, card: card_json(insight.reload)}
      end

      private

      def profile = Finance::Profile.find_or_create_by!(user: current_user)
      def insight = @insight ||= current_user.finance_insights.cards.find(params[:id])
      def rating_key = "insight_rating:#{insight.id}"

      def last_execution_id
        insight.insight_events.where(kind: "action_initiated").order(occurred_at: :desc, id: :desc).first&.metadata&.dig("execution_id")
      end

      def url_builder
        ->(name, **params) {
          raise ArgumentError, "unknown destination" unless name.to_s == "finance_transactions"
          finance_transactions_path(params.compact.reject { |_key, value| value.to_s.empty? })
        }
      end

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

      def feedback_filter = params[:feedback].presence_in(Finance::AssistantFeedback::RATINGS)
      def parsed_time(value) = value.present? ? Time.zone.parse(value.to_s) : nil
      def feedback_for(insight) = Finance::AssistantFeedback.without_legacy(profile.assistant_state)["insight_rating:#{insight.id}"]&.dig("rating")

      def card_json(insight, feedback: :unset)
        feedback_value = (feedback == :unset) ? Finance::AssistantFeedback.without_legacy(profile.assistant_state)["insight_rating:#{insight.id}"] : feedback
        Finance::InsightCardPresentation.card_json(insight, feedback: feedback_value)
      end
    end
  end
end
