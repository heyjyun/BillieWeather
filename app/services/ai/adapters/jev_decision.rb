module Ai
  module Adapters
    # TypeSafe System One takes bounded state and choice questions. No chat, tools,
    # free-text answers or generated rules cross this boundary.
    class JevDecision < Base
      def estimated_billing_units(request)
        _, payload = build(request, stream: false)
        ["decisions", payload.fetch(:questions).size]
      end

      private

      def build(request, stream:)
        raise Error, :unsupported if stream || request.task != Tasks::CATEGORIZE || request.tools.present?
        data = JSON.parse(request.messages.fetch(0).fetch(:content))
        categories = data.fetch("categories")
        items = data.fetch("items")
        unless categories.is_a?(Array) && categories.length.between?(2, 255) && categories.all?(String) &&
            items.is_a?(Array) && items.size.between?(1, Finance::AiCategorizer::MAX_ITEMS)
          raise Error, :unsupported
        end
        @categories = categories.each_with_index.to_h { |label, index| ["c#{index}", label] }
        @items = {}
        state = {}
        questions = {}
        items.each_with_index do |item, index|
          id = "m#{index}"
          @items[id] = item.fetch("key")
          state[id] = item.slice("text", "direction")
          questions[id] = {type: "choice", instructions: "Classify the merchant in #{id} respecting its direction; select Uncategorized if uncertain.",
            criteria: @categories}
        end
        ["/systemone", {model: model, state: state, questions: questions}]
      rescue JSON::ParserError, IndexError, TypeError, NoMethodError # IndexError includes KeyError
        raise Error, :invalid_result
      end

      def parse(body)
        answers = body.fetch("answers")
        raise Error, :invalid_result unless answers.is_a?(Hash) && answers.keys.sort == @items.keys.sort
        confidence = []
        assignments = answers.filter_map do |id, answer|
          raise Error, :invalid_result unless answer.fetch("type") == "choice"
          category = @categories.fetch(answer.fetch("choice"))
          score = answer.fetch("confidence")
          raise Error, :invalid_result unless score.is_a?(Numeric) && score.between?(0, 1)
          confidence << score
          {key: @items.fetch(id), category: category} if score >= 0.95
        end
        usage = body.fetch("usage", {})
        Response.new(text: JSON.generate(assignments: assignments, proposals: []), provider: provider,
          model: body["model"].presence || model, input_tokens: usage["input_tokens"], output_tokens: usage["output_tokens"],
          decision_confidence: confidence.sum.fdiv(confidence.size))
      rescue KeyError, TypeError, NoMethodError
        raise Error, :invalid_result
      end
    end
  end
end
