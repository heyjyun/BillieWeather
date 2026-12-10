module Ai
  module Adapters
    # OpenAI Responses API (POST /v1/responses). Used by BillieWeather AI and by personal OpenAI API
    # keys. Always store: false.
    class OpenaiResponses < Base
      private

      def build(request, stream:)
        body = {model: request.model, store: false, max_output_tokens: request.max_output_tokens}
        body[:instructions] = request.instructions if request.instructions.present?
        body[:input] = request.messages.map { |message| input_item(message) }.flatten
        body[:text] = {format: {type: "json_schema", name: request.schema[:name], strict: true, schema: request.schema[:schema]}} if request.schema
        body[:reasoning] = {effort: request.reasoning_effort} if request.reasoning_effort.present?
        if request.tools.present?
          body[:include] = ["reasoning.encrypted_content"]
          body[:tool_choice] = "none" if request.tools_disabled
          body[:tool_choice] = {type: "function", name: request.required_tool} if request.required_tool
          body[:tools] = request.tools.map { |tool| {type: "function", name: tool[:name], description: tool[:description], parameters: tool[:parameters]} }
        end
        body[:stream] = true if stream
        ["/responses", body]
      end

      def input_item(message)
        case message[:role].to_s
        when "tool" then {type: "function_call_output", call_id: message[:tool_call_id], output: message[:content].to_s}
        when "assistant"
          calls = Array(message[:tool_calls]).map { |call| {type: "function_call", call_id: call[:id], name: call[:name], arguments: JSON.generate(call[:arguments] || {})} }
          text = message[:content].present? ? [{role: "assistant", content: message[:content]}] : []
          message[:continuation_items].presence || (text + calls)
        else {role: message[:role].to_s, content: message[:content].to_s}
        end
      end

      def parse(result)
        raise Error, :invalid_result unless result.is_a?(Hash) && result["output"].is_a?(Array)
        texts = []
        calls = []
        continuation_items = []
        result["output"].each do |output|
          next unless output.is_a?(Hash)
          if output["type"] == "message" && output["content"].is_a?(Array)
            text = output["content"].filter_map do |part|
              part["text"] if part.is_a?(Hash) && part["type"] == "output_text" && part["text"].is_a?(String)
            end.join
            texts << text
            continuation_items << {role: "assistant", content: text} if text.present?
          elsif output["type"] == "reasoning" && output["id"].is_a?(String) && output["encrypted_content"].is_a?(String)
            continuation_items << {type: "reasoning", id: output["id"], summary: [], encrypted_content: output["encrypted_content"]}
          elsif output["type"] == "function_call"
            call = {id: output["call_id"].to_s, name: output["name"].to_s, arguments: parse_arguments(output["arguments"])}
            calls << call
            continuation_items << {type: "function_call", call_id: call[:id], name: call[:name], arguments: JSON.generate(call[:arguments])}
          end
        end
        usage = result["usage"].is_a?(Hash) ? result["usage"] : {}
        Response.new(text: texts.join, tool_calls: calls, input_tokens: usage["input_tokens"], output_tokens: usage["output_tokens"],
          model: result["model"] || @model, provider: provider, status: (result["status"] == "completed") ? "completed" : "incomplete",
          continuation_items: calls.empty? ? [] : continuation_items)
      end

      def parse_arguments(raw)
        value = raw.is_a?(String) ? JSON.parse(raw) : raw
        raise Error, :invalid_result unless value.is_a?(Hash)
        value
      rescue JSON::ParserError
        raise Error, :invalid_result
      end

      def stream_event(event, state)
        case event["type"]
        when "response.output_text.delta" then event["delta"].to_s
        when "response.completed", "response.incomplete", "response.failed"
          final = parse(event["response"] || {})
          state.merge!(finished: true, tool_calls: final.tool_calls, input_tokens: final.input_tokens, output_tokens: final.output_tokens, status: final.status, model: final.model)
          nil
        end
      end
    end
  end
end
