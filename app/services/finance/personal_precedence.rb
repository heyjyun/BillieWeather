module Finance
  # ADR-010 section 2: the precedence resolver and the kind-class guard, a pure function. SHADOW MODE: nothing in
  # the categorizer calls it yet. `Replay` rebuilds the candidates for a stored row and `shadow` records what this
  # resolver would decide next to what the categorizer actually did, without changing anything. Enforcing it is
  # PCI-12 (owner decision OD-C2), behind the `pci_invariant_gate` flag (BILLIE_PCI_INVARIANT_GATE=1; default off).
  #
  # The TypeScript port is packages/finance-core/src/personalClassification/precedence.ts; both run
  # packages/finance-core/fixtures/precedence-guard-cases.json.
  #
  #   layer 0  accounting invariants (a confirmed link, a loan record: `invariants[:fixed]`)
  #   layer 1  the person's own confirmed row (a locked category: `invariants[:locked]`)
  #   layer 2  explicit personal rules          layer 5  global lexicon and keyword lists
  #   layer 3  learned personal preferences     layer 6  regional terminology
  #   layer 4  deterministic financial semantics  layer 7  AI suggestions: proposals only
  module PersonalPrecedence
    KIND_CLASSES = %w[expense income transfer].freeze
    EXPLICIT_LAYER = 2
    IMPLICIT_LAYER = 3
    SEMANTIC_LAYERS = (4..6)
    PROPOSAL_LAYER = 7

    Candidate = Data.define(:layer, :source, :source_id, :category_key, :kind_class, :hidden) do
      def self.build(attrs)
        attrs = attrs.to_h.transform_keys(&:to_sym)
        new(layer: Integer(attrs.fetch(:layer)), source: attrs[:source].to_s, source_id: attrs[:source_id]&.to_s,
          category_key: attrs.fetch(:category_key), kind_class: attrs[:kind_class]&.to_s, hidden: attrs[:hidden] == true)
      end
    end

    # `skipped`: [{layer:, reason:}] (guard, invariant, locked, conflict, hidden_category), in evaluation order.
    # `proposals`: layer-7 category keys; they never decide.
    Decision = Data.define(:category_key, :layer, :source, :source_id, :kind_class, :invariant, :skipped, :proposals) do
      def to_h = super.merge(skipped: skipped.map(&:dup))
    end

    module_function

    # candidates: Candidate or Hash; invariants: {fixed: {category_key:, kind_class:, invariant:},
    # locked: {category_key:, kind_class:}, fixed_kind_class:}; direction: "out" (money out) or "in".
    def resolve(candidates, invariants = {}, direction: "out")
      list = Array(candidates).map { |c| c.is_a?(Candidate) ? c : Candidate.build(c) }.each_with_index
        .sort_by { |c, index| [c.layer, index] }.map(&:first)
      invariants = (invariants || {}).to_h.transform_keys(&:to_sym)
      proposals = list.select { |c| c.layer == PROPOSAL_LAYER }.map(&:category_key).compact.uniq
      list -= list.select { |c| c.layer == PROPOSAL_LAYER }
      skipped = []

      fixed = invariants[:fixed]&.to_h&.transform_keys(&:to_sym)
      locked = invariants[:locked]&.to_h&.transform_keys(&:to_sym)
      if fixed || locked
        decided = fixed || locked
        list.each { |c| skipped << {layer: c.layer, reason: fixed ? "invariant" : "locked"} if c.category_key != decided[:category_key] }
        return Decision.new(category_key: decided[:category_key], layer: fixed ? 0 : 1, source: fixed ? "invariant" : "locked",
          source_id: nil, kind_class: decided[:kind_class]&.to_s, invariant: fixed ? decided[:invariant].to_s : nil,
          skipped: skipped, proposals: proposals)
      end

      fixed_class = invariants[:fixed_kind_class]&.to_s
      floor = list.find { |c| SEMANTIC_LAYERS.cover?(c.layer) && c.kind_class }&.kind_class
      winner = nil
      list.each do |c|
        if winner
          skipped << {layer: c.layer, reason: "conflict"} if c.layer == winner.layer && c.category_key != winner.category_key
          next
        end
        reason = skip_reason(c, direction: direction, fixed_class: fixed_class, floor: floor)
        reason ? skipped << {layer: c.layer, reason: reason} : winner = c
      end

      Decision.new(category_key: winner&.category_key, layer: winner&.layer, source: winner&.source, source_id: winner&.source_id,
        kind_class: winner&.kind_class, invariant: fixed_class && "kind_class", skipped: skipped, proposals: proposals)
    end

    def skip_reason(candidate, direction:, fixed_class:, floor:)
      return "hidden_category" if candidate.hidden
      klass = candidate.kind_class
      return "invariant" if fixed_class && klass && klass != fixed_class
      # No automatic decision puts money out into an income category (audit X-3); only a person's own row edit may.
      return "guard" if direction == "out" && klass == "income"
      # An implicit preference stays inside the kind class the lower layers produce; an explicit rule may cross it.
      return "guard" if candidate.layer == IMPLICIT_LAYER && floor && klass && klass != floor
      nil
    end

    def enforce? = ENV["BILLIE_PCI_INVARIANT_GATE"] == "1"
    def explanations? = ENV["BILLIE_PCI_EXPLANATIONS"] == "1"
    # Shadow recording from the import / recategorize sweep (counters and decision codes only; default off).
    def shadow? = ENV["BILLIE_PCI_SHADOW"] == "1"
    # PCI-4: the retroactive rule batch is audited and undoable (default off: the legacy unaudited sweep).
    def rule_undo? = ENV["BILLIE_PCI_RULE_UNDO"] == "1"

    # In-process shadow counters (per process; the notification is the durable hook).
    module Counters
      @mutex = Mutex.new
      @counts = Hash.new(0)

      class << self
        def increment(name) = @mutex.synchronize { @counts[name] += 1 }
        def snapshot = @mutex.synchronize { @counts.dup }
        def reset! = @mutex.synchronize { @counts.clear }
      end
    end

    # Shadow: compute the decision and compare it with what the categorizer chose. Returns the decision;
    # the caller keeps its own result either way (the actual decision is never changed here).
    def shadow(candidates, invariants = {}, direction: "out", actual_key: nil)
      decision = resolve(candidates, invariants, direction: direction)
      Counters.increment("decisions")
      decision.skipped.each { |s| Counters.increment("skipped.#{s[:reason]}") }
      diverges = decision.category_key != actual_key
      Counters.increment("diverges") if diverges
      ActiveSupport::Notifications.instrument("shadow.personal_precedence", skipped: decision.skipped, layer: decision.layer, diverges: diverges)
      decision
    end

    # Explanation (PCI-2): a plain, deterministic hash, no personal text.
    def explanation(decision)
      {layer: decision.layer, source: decision.source, source_id: decision.source_id, category_key: decision.category_key,
       kind_class: decision.kind_class, invariant: decision.invariant, skipped: decision.skipped, proposals: decision.proposals}
    end
  end
end
