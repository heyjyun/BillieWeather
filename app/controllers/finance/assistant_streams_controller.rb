module Finance
  # Server-sent events for the global Ask Billie panel. Same checks as AssistantController.
  #
  # Events: "start" (page context), "delta" ({text}), then "done" (the full answer, proposals, sources,
  # notices, disclaimer, stored message ids) or "error" ({error, code, status}). General questions stream
  # token deltas when the routed provider supports streaming (Ai::Managed streaming: true). Questions
  # that use financial data run the tool-using agent, whose answer is only known after its last tool
  # round, so it arrives as one delta just before "done".
  class AssistantStreamsController < AssistantController
    include ActionController::Live

    def create
      return render json: {error: "too_large"}, status: :content_too_large if request.raw_post.bytesize > MAX_BODY
      response.headers["Content-Type"] = "text/event-stream"
      response.headers["Cache-Control"] = "no-cache, no-store"
      response.headers["X-Accel-Buffering"] = "no"
      response.headers["Last-Modified"] = Time.now.httpdate
      sse = ActionController::Live::SSE.new(response.stream)
      begin
        use_records = !ResponsePreference.requested(params[:question]) && !AskBillieGuide.product_question?(params[:question]) && AskBillieGlobal.new(current_user).financial_access?
        sse.write({financial_context: use_records}, event: "start")
        answer = ask { |delta| sse.write({text: delta}, event: "delta") }
        sse.write(answer.to_h, event: "done")
      rescue AskBillieGlobal::InvalidQuestion => error
        sse.write({error: error.message, code: "invalid_question", status: 422}, event: "error")
      rescue Ai::Error => error
        sse.write(error_body(error).merge(status: Rack::Utils.status_code(error_status(error))), event: "error")
      rescue ActionController::Live::ClientDisconnected
        nil
      ensure
        sse.close
      end
    end
  end
end
