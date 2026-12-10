require "json"
require "net/http"
require "timeout"

module Ai
  module Adapters
    # The provider adapter interface. Subclasses implement #build (Request -> [path, body]),
    # #parse (JSON body -> Response), #stream_event (one SSE data object -> text delta / final) and
    # #models_path. Everything else is shared: timeouts, a bounded retry for connection failures and
    # 502/503/504 (never after output started), cancellation, SSE streaming and error mapping.
    class Base
      MAX_RESPONSE_BYTES = 2_000_000
      RETRY_STATUSES = %w[502 503 504].freeze

      attr_reader :provider, :model, :base_url, :attempts

      # cancel: any object answering #cancelled? (checked between streamed chunks and retries).
      def initialize(provider:, base_url:, api_key:, model:, allow_private: false, guard: false, retries: 1)
        @provider = provider
        @base_url = base_url.to_s.delete_suffix("/")
        @api_key = api_key
        @model = model
        @allow_private = allow_private
        @guard = guard
        @retries = retries
        @attempts = 0
      end

      def maximum_attempts(stream:) = stream ? 1 : @retries + 1

      def estimated_tokens(request, stream:)
        _, body = build(request, stream: stream)
        # Serialized bytes plus framing provide a conservative input estimate for admission.
        [JSON.generate(body).bytesize + 128, request.max_output_tokens]
      end

      # Returns Ai::Response. With a block, streams: yields each text delta as it arrives.
      def complete(request, cancel: nil, &on_delta)
        raise Error, :not_configured if @model.blank?
        if @api_key.to_s.bytesize >= 8 && request.texts.any? { |text| text.include?(@api_key) }
          raise Error, :sensitive_content
        end
        raise Error, :unsupported if on_delta && (request.schema || request.tools.present?) && !is_a?(OpenaiResponses)
        path, body = build(request.with(model: request.model.presence || @model), stream: block_given?)
        response = post(path, body, timeout: request.timeout, cancel: cancel, stream: block_given? ? on_delta : nil)
        result = response.is_a?(Response) ? response : parse(response)
        if @api_key.present? && [result.model, result.text, result.tool_calls.to_json, result.continuation_items.to_json].any? { |field| field.to_s.include?(@api_key) }
          raise Error, :sensitive_content
        end
        names = request.tools.pluck(:name)
        raise Error, :invalid_result unless result.tool_calls.all? { |call| names.include?(call[:name]) && call[:id].present? }
        raise Error::ToolBudgetExceeded if request.tools_disabled && result.tool_calls.any?
        result
      end

      # Capability discovery: the model ids the endpoint offers (also proves the credential works).
      def list_models
        uri = URI("#{@base_url}#{models_path}")
        response = perform(Net::HTTP::Get.new(uri), uri, timeout: 15)
        check_status!(response)
        data = JSON.parse(response.body.to_s)
        raise Error, :invalid_result unless data.is_a?(Hash) && data["data"].is_a?(Array)
        data["data"].filter_map { |entry| entry["id"] if entry.is_a?(Hash) && entry["id"].is_a?(String) && entry["id"].length.between?(1, 120) }.uniq
      rescue JSON::ParserError
        raise Error, :invalid_result
      end

      private

      def headers = {"Authorization" => "Bearer #{@api_key}"}
      def models_path = "/models"

      def post(path, body, timeout:, cancel:, stream:)
        uri = URI("#{@base_url}#{path}")
        request = Net::HTTP::Post.new(uri)
        request["Content-Type"] = "application/json"
        request.body = JSON.generate(body)
        attempts = 0
        begin
          @attempts = attempts
          raise Error, :cancelled if cancel&.cancelled?
          # A retry never starts after the operation's wall-clock budget is spent, and never runs past it.
          timeout = Deadline.clamp(timeout)
          attempts += 1
          @attempts = attempts
          return perform_stream(request, uri, timeout: timeout, cancel: cancel, on_delta: stream) if stream
          response = perform(request, uri, timeout: timeout)
          raise RetryableStatus if RETRY_STATUSES.include?(response.code) && attempts <= @retries
          check_status!(response)
          raw = response.body.to_s
          raise Error, :invalid_result if raw.bytesize > MAX_RESPONSE_BYTES
          JSON.parse(raw)
        rescue RetryableStatus
          backoff(attempts)
          retry
        rescue Error => error
          raise unless error.code == :unavailable && !stream && attempts <= @retries
          backoff(attempts)
          retry
        end
      rescue JSON::ParserError
        raise Error, :invalid_result
      end

      class RetryableStatus < StandardError; end

      def backoff(attempts) = (sleep(0.25 * attempts) unless Rails.env.test?)

      def connection(uri, timeout)
        BillieJobGuard.guard_side_effect!("AI provider request") # no-op unless a scheduled job enforces its lease
        pinned = @guard ? EndpointGuard.validate!(uri.to_s, allow_private: @allow_private).last : nil
        # A proxy would resolve the user-supplied hostname again and bypass the checked address.
        http = pinned ? Net::HTTP.new(uri.hostname, uri.port, nil) : Net::HTTP.new(uri.hostname, uri.port)
        http.ipaddr = pinned if pinned
        http.use_ssl = uri.scheme == "https"
        http.open_timeout = 5
        http.read_timeout = timeout
        http.write_timeout = 5
        # Test transports can supply HTTP fixtures. Even a configured real key cannot
        # open an inference socket through any adapter in an automated Rails test.
        if Rails.env.test? && http.is_a?(Net::HTTP)
          http.define_singleton_method(:connect) { raise Ai::Error, :blocked_by_policy }
        end
        http.max_retries = 0
        http
      end

      def perform(request, uri, timeout:)
        headers.each { |name, value| request[name] = value }
        Timeout.timeout(timeout + 5) do
          connection(uri, timeout).request(request) { |response| read_bounded_body(response) }
        end
      rescue Timeout::Error # includes Net::ReadTimeout and Net::OpenTimeout
        raise Error, :timeout
      rescue SocketError, IOError, SystemCallError, OpenSSL::SSL::SSLError, Net::HTTPError
        raise Error, :unavailable
      end

      def read_bounded_body(response)
        body = +"".b
        response.read_body do |chunk|
          raise Error, :invalid_result if body.bytesize + chunk.bytesize > MAX_RESPONSE_BYTES
          body << chunk
        end
        response.body = body
      end

      # Server-sent events: yields text deltas, returns the final Response.
      def perform_stream(request, uri, timeout:, cancel:, on_delta:)
        headers.each { |name, value| request[name] = value }
        request["Accept"] = "text/event-stream"
        state = {text: +"", tool_calls: [], input_tokens: nil, output_tokens: nil, status: "completed", model: @model}
        Timeout.timeout(timeout + 5) do
          connection(uri, timeout).request(request) do |response|
            read_bounded_body(response) unless response.is_a?(Net::HTTPSuccess)
            check_status!(response)
            received = 0
            buffer = +""
            response.read_body do |chunk|
              raise Error, :cancelled if cancel&.cancelled?
              received += chunk.bytesize
              raise Error, :invalid_result if received > MAX_RESPONSE_BYTES
              buffer << chunk
              while (separator = /\r?\n\r?\n/.match(buffer))
                event = buffer.slice!(0...separator.end(0))
                data = event.lines.filter_map { |line| line.delete_prefix("data:").strip if line.start_with?("data:") }.join
                if data == "[DONE]"
                  state[:finished] = true
                  next
                end
                next if data.empty?
                payload = JSON.parse(data)
                raise Error, :invalid_result unless payload.is_a?(Hash) && !payload.key?("error")
                delta = stream_event(payload, state)
                if delta.present?
                  state[:text] << delta
                  on_delta.call(delta)
                  raise Error, :cancelled if cancel&.cancelled?
                end
              end
            end
          end
        end
        raise Error, :cancelled if cancel&.cancelled?
        raise Error, :invalid_result unless state[:finished]
        Response.new(text: state[:text], tool_calls: state[:tool_calls], input_tokens: state[:input_tokens], output_tokens: state[:output_tokens],
          model: state[:model], provider: provider, status: state[:status])
      rescue JSON::ParserError
        raise Error, :invalid_result
      rescue Timeout::Error # includes Net::ReadTimeout and Net::OpenTimeout
        raise Error, :timeout
      rescue SocketError, IOError, SystemCallError, OpenSSL::SSL::SSLError, Net::HTTPError
        raise Error, :unavailable
      end

      QUOTA_CODES = %w[insufficient_quota credit_balance_exhausted organization_spend_limit_exceeded project_spend_limit_exceeded
        organization_usage_limit_exceeded billing_error].freeze

      def check_status!(response)
        return if response.is_a?(Net::HTTPSuccess)
        code = response.code.to_s
        raise Error, :auth_failed if code == "401"
        raise Error, :quota if code == "402" || (%w[403 429].include?(code) && quota_body?(response))
        raise Error, :auth_failed if code == "403"
        raise Error, :rate_limited if code == "429"
        raise Error, :unavailable if code.start_with?("5")
        raise Error, :failed
      end

      def quota_body?(response)
        body = response.body.to_s
        return false if body.bytesize > 100_000
        error = JSON.parse(body)["error"]
        error.is_a?(Hash) && (QUOTA_CODES.include?(error["code"]) || QUOTA_CODES.include?(error["type"]))
      rescue JSON::ParserError, TypeError, IOError
        false
      end

      def schema_hint(schema)
        "\nReply with only a JSON object that matches this JSON Schema, no other text:\n#{JSON.generate(schema[:schema])}"
      end
    end
  end
end
