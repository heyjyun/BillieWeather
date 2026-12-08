module Finance
  module Nlp
    # Layer L4's selection policy (docs/architecture/nlp-v2/ADR-008-l4-model-adapter.md): which lines the deterministic
    # layers left open may be offered to a model, and which never may. Pure: it reads the engine's reading (the Hash
    # Finance::Categorizer#nlp_reading returns) and what the deterministic categorizer decided, and touches nothing.
    #
    # A line is never escalated when anything deterministic decided it (a person's rule, an accounting movement,
    # structural transfers and income, learned knowledge, a recognized business, the keyword lists), when the engine
    # recognized it as deliberately uncategorized (person-to-person payments, checks), when a person locked the
    # category, when the description carries text addressed to a classifier, or when money came in without refund
    # wording (income or transfer is an accounting question, not a merchant one). Everything else that is still
    # Uncategorized escalates, with one reason, and the engine's candidates when it had any.
    module Escalation
      Decision = Data.define(:escalate, :reason, :candidates) do
        def escalate? = escalate
        def restricted? = escalate && !candidates.empty?
      end

      # Reasons a line goes to the model, in the order they are tested.
      ESCALATE = %i[conflicting_evidence ambiguous_merchant approximate_merchant low_confidence unknown_international_merchant unknown_merchant unrecognized].freeze
      # Reasons a line never does.
      NEVER = %i[engine_unavailable deterministic decided accounting_movement user_locked instruction_text money_in_unresolved no_safe_text].freeze
      # Escalation reasons whose candidates restrict the answer (the engine had evidence; the model chooses within it).
      RESTRICTING = %i[conflicting_evidence ambiguous_merchant approximate_merchant low_confidence].freeze

      module_function

      # reading: Categorizer#nlp_reading (string keys) or nil. category: what Categorizer#categorize returned.
      # locked: the person locked this row's category. safe_text: Finance::AiCategorizer.clean_text left something.
      def decide(reading:, category:, locked: false, safe_text: true)
        return never(:user_locked) if locked
        return never(:engine_unavailable) unless reading.is_a?(Hash)
        return never(:deterministic) if category.present? && category != Transaction::UNCATEGORIZED
        return never(:deterministic) if reading["key"]
        return never(:decided) if reading["decided"]
        return never(:accounting_movement) if reading["method"] == "semantic" || reading["semantic"]
        reasons = Array(reading["reasons"])
        return never(:instruction_text) if reading.dig("normalized", "instructionText") || reasons.include?("instruction_text_ignored")
        return never(:money_in_unresolved) if reasons.include?("money_in_without_refund_wording")
        return never(:no_safe_text) if !safe_text || reasons.include?("empty_description")

        candidates = ([reading["suggestion"]] + Array(reading["candidates"])).compact.map(&:to_s).reject(&:empty?).uniq
        reason = if reasons.include?("conflicting_terms") then :conflicting_evidence
        elsif reasons.include?("ambiguous_merchant") then :ambiguous_merchant
        elsif reasons.include?("approximate_merchant_name") then :approximate_merchant
        elsif reading["suggestion"] || reasons.include?("weak_term_only") || reading["band"] == "low" then :low_confidence
        elsif reasons.include?("unknown_merchant") then international?(reading) ? :unknown_international_merchant : :unknown_merchant
        else :unrecognized
        end
        Decision.new(escalate: true, reason: reason, candidates: RESTRICTING.include?(reason) ? candidates : [])
      end

      # A business the lexicon does not know, written in a script other than Latin (CJK, Cyrillic, Arabic, ...).
      def international?(reading)
        text = reading.dig("normalized", "folded").to_s
        return false if text.empty?
        script = Language.detect(text)[:script].to_s
        !script.empty? && !%w[latin none].include?(script)
      end

      def never(reason) = Decision.new(escalate: false, reason: reason, candidates: [])
    end
  end
end
