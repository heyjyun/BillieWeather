module Finance
  module Reports
    # Shared by Finance::ReportsAiController (web, session + CSRF) and ClientApi::V1::ReportsController (desktop,
    # bearer token). Hosts implement `reports_user` and `reports_platform`.
    module AiEndpoints
      extend ActiveSupport::Concern

      MAX_BODY = 4.megabytes

      included do
        rate_limit to: 30, within: 1.minute, by: -> { reports_user&.id || request.remote_ip }, only: %i[resolve commentary], scope: "reports/ai",
          with: -> { render json: {error: "rate_limited"}, status: :too_many_requests }
        rate_limit to: 240, within: 1.minute, by: -> { reports_user&.id || request.remote_ip }, only: :signals, scope: "reports/signals",
          with: -> { render json: {error: "rate_limited"}, status: :too_many_requests }
      end

      def resolve
        body = reports_body
        text = body["text"].to_s
        return render(json: {error: "invalid"}, status: :unprocessable_entity) if text.strip.empty? || text.length > 2000
        outcome = Finance::Reports::Resolver.new(user: reports_user, text: text, locale: body["locale"].to_s).call
        if outcome.definition
          Finance::Reports::Learning.record(reports_user, "report_generated", platform: reports_platform, level: outcome.level,
            request_fingerprint: Finance::Reports::Learning.fingerprint(text))
        end
        render json: outcome.as_json
      end

      def commentary
        body = reports_body
        definition = body["definition"].is_a?(Hash) ? body["definition"] : {} # client data: a string here must not 500
        content = Finance::Reports::Commentary.new(user: reports_user, result: body["result"], title: definition["title"], locale: body["locale"].to_s).call
        render json: {commentary: content}
      rescue Finance::Reports::Commentary::Unavailable => error
        render json: {commentary: nil, reason: error.message}
      end

      def signals
        body = reports_body
        signal = body["signal"].to_s
        return render(json: {error: "invalid"}, status: :unprocessable_entity) unless Finance::ReportSignal::SIGNALS.include?(signal) && signal != "unsupported_request"
        detail = body["detail"].is_a?(Hash) ? body["detail"] : {}
        learned = nil
        if signal == "feedback_positive" && detail["requestText"].present? && detail["definition"].is_a?(Hash)
          learned = Finance::Reports::Learning.approve(reports_user, definition_json: detail["definition"], request_text: detail["requestText"].to_s.first(2000), platform: reports_platform)
        else
          Finance::Reports::Learning.record(reports_user, signal, platform: reports_platform,
            template_key: detail["templateId"].to_s.first(64).presence, report_uuid: detail["reportUuid"].to_s[/\A\h{8}-\h{4}-\h{4}-\h{4}-\h{12}\z/],
            visualization: detail["visualization"].to_s.first(32).presence, format: detail["format"].to_s.first(8).presence,
            request_fingerprint: detail["requestText"].present? ? Finance::Reports::Learning.fingerprint(detail["requestText"].to_s.first(2000)) : nil)
        end
        render json: {ok: true, learned: learned&.uuid}
      end

      private

      def reports_body
        raw = request.raw_post.to_s
        raise ActionController::BadRequest, "too large" if raw.bytesize > MAX_BODY
        parsed = raw.empty? ? {} : JSON.parse(raw)
        parsed.is_a?(Hash) ? parsed : {}
      rescue JSON::ParserError
        {}
      end
    end
  end
end
