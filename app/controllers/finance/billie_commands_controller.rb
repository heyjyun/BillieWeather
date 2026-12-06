module Finance
  # Billie Command Engine endpoints (protocol billie-command/1.0, docs/architecture/billie-command.md).
  # Signed-in only, CSRF-protected (same-origin JSON), no-store, size- and rate-limited. The person and
  # their tenant come from the session; nothing in a body can name another person, account owner or
  # permission. Responses are the events of BillieCommand::Gateway:
  #   POST interpret  text/event-stream when the client asks for it (live progress), else {events: [...]}
  #   POST clarify / confirm / cancel / undo, GET executions/:id (recovery after a lost connection)
  #   POST conversation/reset  forget one conversation (Conversation::Store#reset!)
  class BillieCommandsController < ApplicationController
    MAX_BODY = 16.kilobytes
    URLS = %w[finance_dashboard finance_transactions finance_accounts finance_fixed_assets finance_categories finance_budgets finance_recurring_rules
      finance_ledger_report finance_forecast finance_statements finance_receipts finance_data_management finance_insights finance_settings
      finance_tax_overview finance_tax_profile finance_tax_planning finance_tax_preparation finance_fixed_asset finance_financing].freeze

    before_action :authenticate_user!
    before_action :parse_body, except: [:show, :registry, :feedback_preview]
    # A body that is not JSON never reaches an action (Rails parses JSON bodies as soon as params are read).
    rescue_from ActionDispatch::Http::Parameters::ParseError, with: -> { render json: {error: "malformed"}, status: :bad_request }
    before_action { response.headers["Cache-Control"] = "no-store, private" }
    rate_limit to: 40, within: 1.minute, by: -> { current_user&.id || request.remote_ip }, only: :interpret, scope: "billie_command/interpret",
      with: -> { render json: {error: "rate_limited"}, status: :too_many_requests }
    rate_limit to: 120, within: 1.minute, by: -> { current_user&.id || request.remote_ip }, only: %i[clarify confirm cancel undo show registry reset_conversation feedback_preview contribution_quote], scope: "billie_command/other",
      with: -> { render json: {error: "rate_limited"}, status: :too_many_requests }

    def interpret
      return stream_interpret if request.headers["Accept"].to_s.include?("text/event-stream")
      render json: {events: run { |gateway| gateway.interpret(@body) }}
    end

    def contribution_quote
      return head :forbidden unless Community::MembershipEntitlements.contribution_rewards?(current_user)
      preview = BillieCommand::FeedbackDiagnostics.preview(current_user, params[:request_id])
      return head :conflict unless BillieCommand::ContributionQuestions.reward_quote_available?(preview)
      items = @body["activities"]
      return head :unprocessable_entity unless items.is_a?(Array) && items.size <= 8 && items.all? { |item| BillieCredits::RewardPolicy.activity?(item) }
      render json: BillieCredits::RewardPolicy.quote(user: current_user, activities: items)
    rescue Community::MembershipEntitlements::Ineligible
      head :forbidden
    rescue ActiveRecord::RecordNotFound
      head :not_found
    end

    def feedback_preview
      preview = BillieCommand::FeedbackDiagnostics.preview(current_user, params[:request_id])
      reason = params[:reason]
      return head :unprocessable_entity if reason && !BillieCommand::ContributionQuestions::REASONS.include?(reason)
      render json: {diagnostics: preview, question: BillieCommand::ContributionQuestions.for(preview, reason: reason),
                    reward_invitation: BillieCommand::ContributionQuestions.eligible_for_invitation?(preview) && Community::MembershipEntitlements.contribution_rewards?(current_user)}
    rescue ActiveRecord::RecordNotFound
      head :not_found
    end

    def clarify
      render json: {events: run { |gateway| gateway.clarify(params[:id], @body["answers"]) }}
    end

    def confirm
      render json: {events: run { |gateway| gateway.confirm(params[:id], @body["token"], acknowledged: @body["acknowledged"] == true, edits: @body["edits"].is_a?(Array) ? @body["edits"].first(100) : nil) }}
    end

    def cancel
      render json: {events: run { |gateway| gateway.cancel(params[:id]) }}
    end

    def undo
      render json: {events: run { |gateway| gateway.undo(@body["token"]) }}
    end

    def show
      render json: {events: run { |gateway| gateway.show(params[:id]) }}
    end

    # "Start a new conversation": forgets what this person's conversation established and cancels the preview it left
    # awaiting confirmation. Only the signed-in person's own turns can be reached (the id is a key within them).
    def reset_conversation
      result = BillieCommand::Conversation::Store.new(current_user, @body["conversation_id"]).reset!
      render json: {reset: true}.merge(result)
    end

    # The allowlisted commands this person can use (for clients and documentation). No data.
    def registry
      available = BillieCommand::Registry.available_for(current_user).map(&:id)
      manifest = BillieCommand::Registry.manifest
      render json: manifest.merge(commands: manifest[:commands].select { |command| available.include?(command[:id]) })
    end

    private

    def run
      gateway = BillieCommand::Gateway.new(user: current_user, urls: url_builder)
      yield gateway
      gateway.events.log
    rescue ActiveRecord::RecordNotFound
      [{event: "command.failed", status: "failed", params: {code: "not_found"}, payload: {committed: false}}]
    end

    # Server-sent events from a lazily enumerated body, written in the request thread as each pipeline
    # stage happens. (Not ActionController::Live: its worker thread would turn Devise's unauthenticated
    # `throw :warden` into a 500.) A client that goes away stops receiving; the work still runs to its
    # authoritative end, and the client recovers the state with GET executions/:id or the same request id.
    def stream_interpret
      response.headers["Content-Type"] = "text/event-stream"
      response.headers["Cache-Control"] = "no-cache, no-store, private"
      response.headers["X-Accel-Buffering"] = "no"
      response.headers["Last-Modified"] = Time.now.httpdate
      user, urls, body = current_user, url_builder, @body
      self.response_body = Enumerator.new do |out|
        connected = true
        writer = lambda do |event|
          next unless connected
          out << "id: #{event[:sequence]}\nevent: #{event[:event]}\ndata: #{event.to_json}\n\n"
        rescue IOError, SystemCallError
          connected = false
        end
        BillieCommand::Gateway.new(user: user, urls: urls, emit: writer).interpret(body, cancel: BillieCommand::Gateway::Cancellation.new(check: -> { !connected }))
      end
    end

    def url_builder
      ->(name, **params) {
        raise ArgumentError, "unknown destination" unless URLS.include?(name.to_s)
        public_send("#{name}_path", params.compact.reject { |_k, v| v.to_s.empty? })
      }
    end

    def parse_body
      raw = request.raw_post
      return render json: {error: "too_large"}, status: :content_too_large if raw.bytesize > MAX_BODY
      @body = raw.empty? ? {} : JSON.parse(raw)
      render json: {error: "malformed"}, status: :bad_request unless @body.is_a?(Hash)
    rescue JSON::ParserError
      render json: {error: "malformed"}, status: :bad_request
    end
  end
end
