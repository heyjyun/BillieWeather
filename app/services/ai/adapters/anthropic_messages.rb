module Ai
  module Adapters
    # Anthropic Messages API (POST /v1/messages, anthropic-version 2023-06-01), with a personal
    # Anthropic API key. Structured output uses a forced tool call whose input is the JSON object.
    class AnthropicMessages < Base
      VERSION = "2023-06-01"

      private

      def headers = {"x-api-key" => @api_key.to_s, "anthropic-version" => VERSION}
      def models_path = "/v1/models"

      def build(request, stream:)
        body = {model: request.model, max_tokens: request.max_output_tokens, messages: wire_messages(request.messages)}
        body[:system] = request.instructions if request.instructions.present?
        @structured = request.schema&.fetch(:name)
        tools = request.tools.map { |tool| {name: tool[:name], description: tool[:description].to_s, input_schema: tool[:parameters]} }
        body[:tool_choice] = {type: "tool", name: request.required_tool} if request.required_tool
        if request.schema
          tools << {name: request.schema[:name], description: "Return the result.", input_schema: request.schema[:schema]}
          body[:tool_choice] = {type: "tool", name: request.schema[:name]}
        end
        body[:tools] = tools if tools.any?
        body[:tool_choice] = {type: "none"} if request.tools_disabled && tools.any?
        body[:stream] = true if stream
        ["/v1/messages", body]
      end

      def wire_messages(messages)
        messages.chunk { |message| message[:role].to_s == "tool" }.flat_map do |tool_results, group|
          if tool_results
            [{role: "user", content: group.flat_map { |message| wire_message(message).fetch(:content) }}]
          else
            group.map { |message| wire_message(message) }
          end
        end
      end

      def wire_message(message)
        case message[:role].to_s
        when "tool" then {role: "user", content: [{type: "tool_result", tool_use_id: message[:tool_call_id], content: message[:content].to_s}]}
        when "assistant"
          blocks = message[:content].present? ? [{type: "text", text: message[:content]}] : []
          blocks += Array(message[:tool_calls]).map { |call| {type: "tool_use", id: call[:id], name: call[:name], input: call[:arguments] || {}} }
          {role: "assistant", content: blocks}
        else {role: "user", content: message[:content].to_s}
        end
      end

      def parse(result)
        raise Error, :invalid_result unless result.is_a?(Hash) && result["content"].is_a?(Array)
        texts = []
        calls = []
        result["content"].each do |block|
          next unless block.is_a?(Hash)
          if block["type"] == "text"
            texts << block["text"].to_s
          elsif block["type"] == "tool_use"
            raise Error, :invalid_result unless block["input"].is_a?(Hash)
            if block["name"] == @structured
              texts << JSON.generate(block["input"] || {})
            else
              calls << {id: block["id"].to_s, name: block["name"].to_s, arguments: block["input"].is_a?(Hash) ? block["input"] : {}}
            end
          end
        end
        usage = result["usage"].is_a?(Hash) ? result["usage"] : {}
        Response.new(text: @structured ? texts.last.to_s : texts.join, tool_calls: calls, input_tokens: usage["input_tokens"],
          output_tokens: usage["output_tokens"], model: result["model"] || @model, provider: provider,
          status: (result["stop_reason"] == "max_tokens") ? "incomplete" : "completed")
      end

      def stream_event(event, state)
        case event["type"]
        when "message_stop"
          state[:finished] = true
          nil
        when "message_start"
          state[:input_tokens] = event.dig("message", "usage", "input_tokens")
          nil
        when "content_block_delta" then (event.dig("delta", "type") == "text_delta") ? event.dig("delta", "text").to_s : nil
        when "message_delta"
          state[:output_tokens] = event.dig("usage", "output_tokens")
          state[:status] = "incomplete" if event.dig("delta", "stop_reason") == "max_tokens"
          nil
        end
      end
    end
  end
end
