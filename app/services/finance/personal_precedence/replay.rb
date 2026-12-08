module Finance
  module PersonalPrecedence
    # Deterministic replay (ADR-010 section 4, PCI-2): rebuilds the layered candidates for one line from the person's
    # own rules, preferences and today's built-in knowledge, reads them through PersonalPrecedence.resolve, and
    # compares the result with what Finance::Categorizer actually chose. Read-only; nothing is written and nothing
    # personal leaves the process. Category identities are category NAMES here (what Categorizer returns).
    #
    # Replay only uses Categorizer's public readers (categorize, nlp_reading, structural_key, builtin_key, tree), so
    # shadow mode needs no change to categorizer.rb.
    class Replay
      Result = Data.define(:actual, :decision, :explanation, :differs, :stored_differs)

      def initialize(user:, nlp: true, categorizer: nil)
        @user = user
        @categorizer = categorizer || Categorizer.new(user: user, nlp: nlp)
      end

      # `transaction` (optional, the person's own row): a locked category is a layer-1 fact, and the stored category is
      # compared with today's decision ("Stored decision differs from today's rules").
      # `invariants`: extra layer-0 facts from the caller (ADR-009: a confirmed link, a loan record).
      # `actual:` is the categorizer's own answer when the caller already has it; `shadow: false` resolves without counting.
      def call(description:, amount:, account_type: nil, transaction: nil, invariants: {}, actual: nil, shadow: true)
        amount = BigDecimal(amount.to_s)
        actual ||= @categorizer.categorize(description, amount, account_type: account_type)
        invariants = invariants.to_h.dup
        if transaction && transaction.user_id == @user.id && Array(transaction.user_locked_fields).include?("category")
          invariants[:locked] ||= {category_key: transaction.category, kind_class: kind_of(transaction.category)}
        end
        cands = candidates(description, amount, account_type)
        direction = amount.positive? ? "in" : "out"
        decision = if shadow
          PersonalPrecedence.shadow(cands, invariants, direction: direction, actual_key: actual)
        else
          PersonalPrecedence.resolve(cands, invariants, direction: direction)
        end
        stored_differs = transaction && transaction.category != decision.category_key && !decision.category_key.nil? ? true : false
        Result.new(actual: actual, decision: decision, explanation: PersonalPrecedence.explanation(decision),
          differs: decision.category_key != actual && !(decision.category_key.nil? && actual == Transaction::UNCATEGORIZED),
          stored_differs: stored_differs)
      end

      def candidates(description, amount, account_type)
        out = []
        reading = @categorizer.nlp_reading
        key = Categorizer.merchant_key(description)
        if key && (rule = @user.finance_merchant_rules.find_by(merchant_key: key, income: amount.positive?))
          out << candidate(2, "merchant_rule", "merchant_rule:#{rule.id}", rule.category)
        end
        exact = amount.negative? && Knowledge.merchant(description)
        knowledge = exact && Knowledge.active_rules(@user, @categorizer.tree)[exact]
        if knowledge
          layer = (knowledge[:source] == "personal") ? 3 : 5
          out << candidate(layer, "knowledge_#{knowledge[:source]}", "knowledge:#{exact}", knowledge[:name])
        end
        if reading && reading["method"] == "semantic" && reading["key"]
          out << candidate(4, "nlp_semantic", nil, @categorizer.tree.name_for_key(reading["key"]))
        end
        if (structural = @categorizer.structural_key(description, amount, account_type: account_type))
          out << candidate(4, "structural", nil, @categorizer.tree.name_for_key(structural))
        end
        if reading && reading["method"] != "semantic" && reading["key"]
          out << candidate(5, "nlp_lexicon", nil, @categorizer.tree.name_for_key(reading["key"]))
        end
        if (builtin = @categorizer.builtin_key(description))
          out << candidate(5, "builtin", nil, @categorizer.tree.name_for_key(builtin))
        end
        out
      end

      private

      def candidate(layer, source, source_id, name)
        node = @categorizer.tree.node(name)
        {layer: layer, source: source, source_id: source_id, category_key: name, kind_class: node&.kind, hidden: !!node&.hidden}
      end

      def kind_of(name) = @categorizer.tree.node(name)&.kind
    end
  end
end
