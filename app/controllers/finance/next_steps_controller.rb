module Finance
  # AI Insight's recommendations for the signed-in book. They are always computed: there is no
  # visibility switch. Users dismiss, snooze or act on individual recommendations instead.
  class NextStepsController < BaseController
    def show
      facts = NextStepFacts.for(current_user, @profile, finance_today)
      render json: {facts: facts, state: AssistantFeedback.without_legacy(@profile.assistant_state)}
    end

    def update
      body = request.request_parameters
      state = AssistantFeedback.apply(@profile, body["key"], body["value"], expected: body.fetch("expected", :any))
      render json: {state: AssistantFeedback.without_legacy(state)}
    rescue AssistantFeedback::Invalid
      head :unprocessable_entity
    end
  end
end
