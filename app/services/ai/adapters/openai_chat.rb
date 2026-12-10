module Ai
  module Adapters
    # OpenAI-compatible Chat Completions (POST {base}/chat/completions): Gemini's compatibility
    # endpoint, DeepSeek, OpenRouter, custom endpoints, Ollama, LM Studio, llama.cpp and an OpenClaw
    # gateway with its chatCompletions endpoint enabled. How structured output is requested depends
    # on what the provider supports (ProviderCatalog `structured`).
    class OpenaiChat < Base
      private

      def headers = @api_key.present? ? super : {}

      def structured_mode = ProviderCatalog.key?(provider) ? ProviderCatalog.fetch(provider).structured : :json_object

      def build(request, stream:)
        system = request.instructions.to_s
        if request.schema && structured_mode != :json_schema
          system += schema_hint(request.schema)
        end
        messages = []
        messages << {role: "system", content: system} if system.present?
        messages += request.messages.map { |message| wire_message(message) }
        body = {model: request.model, messages: messages, max_tokens: request.max_output_tokens}
        if request.schema
          body[:response_format] = (structured_mode == :json_schema) ? {type: "json_schema", json_schema: {name: request.schema[:name], strict: true, schema: request.schema[:schema]}} : {type: "json_object"}
        end
        if request.tools.present?
          body[:tool_choice] = "none" if request.tools_disabled
          body[:tool_choice] = {type: "function", function: {name: request.required_tool}} if request.required_tool
          body[:tools] = request.tools.map { |tool| {type: "function", function: {name: tool[:name], description: tool[:description].to_s, parameters: tool[:parameters]}} }
        end
        if stream
          body[:stream] = true
          body[:stream_options] = {include_usage: true}
        end
        ["/chat/completions", body]
      end

      def wire_message(message)
        case message[:role].to_s
        when "tool" then {role: "tool", tool_call_id: message[:tool_call_id], content: message[:content].to_s}
        when "assistant"
          wire = {role: "assistant", content: message[:content].to_s}
          calls = Array(message[:tool_calls]).map do |call|
            wire_call = {id: call[:id], type: "function", function: {name: call[:name], arguments: JSON.generate(call[:arguments] || {})}}
            # Gemini 3 refuses the next turn (HTTP 400) unless each function call's thought_signature comes back unchanged.
            call[:extra_content] ? wire_call.merge(extra_content: call[:extra_content]) : wire_call
          end
          calls.any? ? wire.merge(tool_calls: calls) : wire
        else {role: "user", content: message[:content].to_s}
        end
      end

      def parse(result)
        choice = (result.is_a?(Hash) && result["choices"].is_a?(Array)) ? result["choices"].first : nil
        raise Error, :invalid_result unless choice.is_a?(Hash) && choice["message"].is_a?(Hash)
        message = choice["message"]
        calls = Array(message["tool_calls"]).filter_map do |call|
          next unless call.is_a?(Hash) && call["function"].is_a?(Hash)
          parsed = {id: call["id"].to_s, name: call.dig("function", "name").to_s, arguments: parse_arguments(call.dig("function", "arguments"))}
          # Provider-opaque data that must be echoed back with the call (Gemini: extra_content.google.thought_signature).
          signature = call.dig("extra_content", "google", "thought_signature") if call["extra_content"].is_a?(Hash) && call["extra_content"]["google"].is_a?(Hash)
          (signature.is_a?(String) && signature.bytesize <= 65_536) ? parsed.merge(extra_content: {google: {thought_signature: signature}}) : parsed
        end
        usage = result["usage"].is_a?(Hash) ? result["usage"] : {}
        Response.new(text: strip_fences(message["content"].to_s), tool_calls: calls, input_tokens: usage["prompt_tokens"],
          output_tokens: usage["completion_tokens"], model: result["model"] || @model, provider: provider,
          status: (choice["finish_reason"] == "length") ? "incomplete" : "completed")
      end

      def parse_arguments(raw)
        value = raw.is_a?(String) ? JSON.parse(raw) : raw
        raise Error, :invalid_result unless value.is_a?(Hash)
        value
      rescue JSON::ParserError
        raise Error, :invalid_result
      end

      # Local models often wrap JSON in ```json fences despite json_object mode.
      def strip_fences(text) = text.strip.sub(/\A```(?:json)?\s*/i, "").sub(/\s*```\z/, "")

      def stream_event(event, state)
        if event["usage"].is_a?(Hash)
          state[:input_tokens] = event.dig("usage", "prompt_tokens")
          state[:output_tokens] = event.dig("usage", "completion_tokens")
        end
        choice = Array(event["choices"]).first
        return unless choice.is_a?(Hash)
        state[:finished] = true if choice["finish_reason"].present?
        state[:status] = "incomplete" if choice["finish_reason"] == "length"
        choice.dig("delta", "content").to_s.presence
      end
    end
  end
end
