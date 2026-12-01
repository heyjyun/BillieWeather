module Finance
  # Billie Command Engine endpoints (protocol billie-command/1.0, docs/architecture/billie-command.md).
  # Signed-in only, CSRF-protected (same-origin JSON), no-store, size- and rate-limited. The person and
  # their tenant come from the session; nothing in a body can name another person, account owner or
  # permission. Responses are the events of BillieCommand::Gateway:
  #   POST interpret  text/event-stream when the client asks for it (live progress), else {events: [...]}
  #   POST clarify / confirm / cancel / undo, GET executions/:id (recovery after a lost connection)
  class BillieCommandsController < ApplicationController
    include ActionController::Live

    MAX_BODY = 16.kilobytes
    URLS = %w[finance_dashboard finance_transactions finance_accounts finance_fixed_assets finance_categories finance_budgets finance_recurring_rules
      finance_ledger_report finance_forecast finance_statements finance_receipts finance_data_management finance_insights finance_settings].freeze

    before_action :authenticate_user!
    before_action :parse_body, except: [:show, :registry]
    # A body that is not JSON never reaches an action (Rails parses JSON bodies as soon as params are read).
    rescue_from ActionDispatch::Http::Parameters::ParseError, with: -> { render json: {error: "malformed"}, status: :bad_request }
    # Set before rendering: with ActionController::Live the response is committed as soon as it is written.
    before_action { response.headers["Cache-Control"] = "no-store, private" }
    rate_limit to: 40, within: 1.minute, by: -> { current_user&.id || request.remote_ip }, only: :interpret, scope: "billie_command/interpret",
      with: -> { render json: {error: "rate_limited"}, status: :too_many_requests }
    rate_limit to: 120, within: 1.minute, by: -> { current_user&.id || request.remote_ip }, only: %i[clarify confirm cancel undo show registry], scope: "billie_command/other",
      with: -> { render json: {error: "rate_limited"}, status: :too_many_requests }

    def interpret
      return stream_interpret if request.headers["Accept"].to_s.include?("text/event-stream")
      render json: {events: run { |gateway| gateway.interpret(@body) }}
    end

    def clarify
      render json: {events: run { |gateway| gateway.clarify(params[:id], @body["answers"]) }}
    end

    def confirm
      render json: {events: run { |gateway| gateway.confirm(params[:id], @body["token"], acknowledged: @body["acknowledged"] == true) }}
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

    def stream_interpret
      response.headers["Content-Type"] = "text/event-stream"
      response.headers["Cache-Control"] = "no-cache, no-store, private"
      response.headers["X-Accel-Buffering"] = "no"
      response.headers["Last-Modified"] = Time.now.httpdate
      sse = ActionController::Live::SSE.new(response.stream)
      cancelled = false
      writer = lambda do |event|
        sse.write(event, event: event[:event], id: event[:sequence])
      rescue ActionController::Live::ClientDisconnected, IOError
        # The work continues to its authoritative end; the client recovers the state with GET executions/:id.
        cancelled = true
      end
      gateway = BillieCommand::Gateway.new(user: current_user, urls: url_builder, emit: writer)
      gateway.interpret(@body, cancel: -> { cancelled })
    rescue ActionController::Live::ClientDisconnected
      nil
    ensure
      sse&.close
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
