module Ai
  # The unified request every adapter accepts.
  #   messages: [{role: "user"|"assistant"|"tool", content: String, tool_call_id:, tool_calls:}]
  #   schema:   {name:, schema:} for structured JSON output
  #   tools:    [{name:, description:, parameters: JSON Schema}]
  Request = Data.define(:task, :instructions, :messages, :schema, :tools, :max_output_tokens, :reasoning_effort, :model, :timeout, :store) do
    def initialize(task:, messages:, instructions: nil, schema: nil, tools: [], max_output_tokens: 2000, reasoning_effort: nil, model: nil, timeout: 45, store: false)
      super
    end

    def texts = [instructions.to_s] + messages.map { |message| message[:content].to_s }
  end

  # The unified response. `status` is "completed" or "incomplete"; `text` is the joined output text;
  # tool_calls: [{id:, name:, arguments: Hash}].
  Response = Data.define(:text, :tool_calls, :input_tokens, :output_tokens, :model, :provider, :status) do
    def initialize(text: "", tool_calls: [], input_tokens: nil, output_tokens: nil, model: nil, provider: nil, status: "completed")
      super
    end

    def completed? = status == "completed"

    def json
      JSON.parse(text)
    rescue JSON::ParserError
      raise Error, :invalid_result
    end
  end
end
