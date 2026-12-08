module Finance
  module Nlp
    # Port of packages/finance-core/src/nlp/classify.ts: the layered classifier. `classify` returns a Hash with
    # string keys in the shape of parity.ts `parityOutput`, plus "lexicon".
    class Classify
      Override = Struct.new(:phrase, :key, :dir, keyword_init: true)
      Decision = Struct.new(:key, :score, :method, :candidates, :decided)

      # Accounting movements whose words name no merchant: a correction of such a line teaches nothing about
      # other lines (docs/architecture/nlp-v2/ADR-004-feedback-scope.md).
      LINE_ONLY = %w[p2p check transfer cash card_payment investment].freeze

      APPLY = Lexicon::APPLY_THRESHOLD
      SUGGEST = Lexicon::SUGGEST_THRESHOLD

      def self.shared = (@shared ||= new)

      def self.band(score)
        if score >= 0.9 then "high"
        elsif score >= APPLY then "medium"
        elsif score >= SUGGEST then "low"
        else "none"
        end
      end

      def self.unique(keys, except)
        keys.select { |key| !key.nil? && key != "" && key != except }.uniq
      end

      def self.root_of(key) = Lexicon.root_of(key)

      # `overrides` are one person's own entries (the user layer): Hashes or Overrides with phrase, key, dir.
      def initialize(overrides: [])
        @overrides = Fold::PhraseSet.new
        overrides.each do |item|
          override = item.is_a?(Override) ? item : Override.new(phrase: fetch(item, :phrase), key: fetch(item, :key), dir: fetch(item, :dir))
          next if !override.key.nil? && !Lexicon::CATEGORY_KEYS.include?(override.key)

          @overrides.add(override.phrase, override)
        end
      end

      def classify(description:, amount_minor:, account_type: nil)
        normalized = Normalize.description(description)
        direction = (amount_minor > 0) ? "in" : "out"
        liability = !account_type.nil? && account_type.to_s != "" && Finance::Domain.liability?(account_type)
        evidence = []
        reasons = []
        evidence << {"layer" => "processor", "id" => normalized.processor.id, "text" => normalized.processor.name} if normalized.processor

        finish = lambda do |decision, semantic, merchant|
          suggestion = (!decision.key.nil? && decision.score >= SUGGEST) ? decision.key : nil
          unknown = merchant ? nil : Merchant.unknown_name(normalized)
          {
            "key" => (decision.score >= APPLY) ? decision.key : nil,
            "suggestion" => suggestion,
            "candidates" => self.class.unique(decision.candidates, suggestion),
            "score" => decision.score,
            "band" => (decision.key.nil? && decision.decided != true) ? "none" : self.class.band(decision.score),
            "method" => decision.method,
            "semantic" => semantic,
            "decided" => decision.decided == true,
            "reasons" => reasons.dup,
            "merchant" => if merchant
                            {"id" => merchant.entity.id, "name" => merchant.name, "known" => true, "method" => merchant.method, "parent" => merchant.entity.parent}
                          elsif unknown
                            {"id" => nil, "name" => unknown, "known" => false, "method" => nil, "parent" => nil}
                          end,
            "processor" => normalized.processor&.id,
            "channel" => normalized.channel,
            "correctionScope" => (LINE_ONLY.include?(semantic) || normalized.instruction_text || normalized.folded.empty?) ? "transaction" : "merchant",
            "evidence" => evidence.dup,
            "lexicon" => Lexicon::VERSION,
            "normalized" => {
              "clean" => normalized.clean, "folded" => normalized.folded, "merchantText" => normalized.merchant_text,
              "storeNumber" => normalized.store_number, "region" => normalized.region, "references" => normalized.references,
              "truncated" => normalized.truncated, "instructionText" => normalized.instruction_text, "steps" => normalized.steps
            }
          }
        end

        reasons << "instruction_text_ignored" if normalized.instruction_text
        if normalized.folded.empty?
          reasons << "empty_description" unless normalized.instruction_text
          return finish.call(Decision.new(nil, 0, "none", [], false), nil, nil)
        end

        # L0: the person's own entries. The longest phrase wins; at equal length the first one given.
        own = if @overrides.size > 0
          @overrides.find(normalized.folded, normalized.tokens)
            .select { |hit| hit.payload.dir.nil? || hit.payload.dir == "" || hit.payload.dir == direction }
            .each_with_index.min_by { |hit, index| [-(hit.stop - hit.start), index] }&.first
        end
        if own
          evidence << {"layer" => "user", "id" => "override", "text" => own.phrase}
          return finish.call(Decision.new(own.payload.key, 1, "user_rule", [], true), nil, Merchant.resolve(normalized))
        end

        semantic = semantic_rule(normalized, direction, liability)
        merchant = Merchant.resolve(normalized)
        strong_merchant = !merchant.nil? && merchant.method == "name" && merchant.at_start
        terms = term_hits(normalized, merchant)
        strong_terms = terms.select { |hit| hit.payload.strong }
        refund_wording = !Lexicon::REFUND_MARKERS.find(normalized.folded, normalized.tokens).empty?
        spending = direction == "out" || liability || refund_wording

        decide_semantic = lambda do
          rule = semantic[:rule]
          evidence << {"layer" => "semantics", "id" => rule.id, "text" => semantic[:text]}
          reasons << ((rule.semantic == "p2p") ? "person_to_person" : "not_categorized_by_design") if rule.key.nil?
          finish.call(Decision.new(rule.key, rule.score, "semantic", rule.candidates, rule.key.nil?), rule.semantic, merchant)
        end

        return decide_semantic.call if semantic && !semantic[:rule].soft && !(semantic[:rule].yields_to_entity && strong_merchant && spending)

        unless spending
          return decide_semantic.call if semantic

          reasons << "money_in_without_refund_wording"
          evidence << {"layer" => "merchant", "id" => merchant.entity.id, "text" => merchant.matched} if merchant
          return finish.call(Decision.new(nil, 0, "none", [], false), nil, merchant)
        end

        term_keys = self.class.unique(strong_terms.map { |hit| hit.payload.key }, nil)
        term_roots = term_keys.map { |key| self.class.root_of(key) }.to_set
        per_root = {}
        strong_terms.each { |hit| per_root[self.class.root_of(hit.payload.key)] = (per_root[self.class.root_of(hit.payload.key)] || 0) + 1 }
        ranked = per_root.each_with_index.sort_by { |(_root, count), index| [-count, index] }.map(&:first)
        majority = (ranked.length > 1 && ranked[0][1] > ranked[1][1]) ? ranked[0][0] : nil
        last_term = majority ? strong_terms.rfind { |hit| self.class.root_of(hit.payload.key) == majority } : strong_terms.last
        term_score = if term_keys.length <= 1 then 0.8
        elsif term_roots.size == 1 then 0.75
        elsif majority then APPLY
        else 0.6
        end

        # A one-word brand followed by a description of some other trade: the description decides.
        if merchant && merchant.method == "name" && merchant.at_start && merchant.span && !merchant.entity.yields && !merchant.entity.cat.nil? &&
            !Fold.cjk?(merchant.matched) && !Fold.fold(merchant.matched).include?(" ")
          span = merchant.span
          entity = merchant.entity
          after = strong_terms.select { |hit| hit.start >= span[1] }
          last = after.last
          related = ([entity.cat] + entity.alt).map { |key| self.class.root_of(key) }.to_set
          if last && after.all? { |hit| !related.include?(self.class.root_of(hit.payload.key)) }
            evidence << {"layer" => "terms", "id" => last.payload.key, "text" => last.phrase}
            reasons << "brand_word_in_other_sense"
            return finish.call(Decision.new(last.payload.key, [term_score, 0.75].min, "term", self.class.unique(term_keys + [entity.cat], nil), false), nil, nil)
          end
        end

        if merchant
          entity = merchant.entity
          evidence << {"layer" => "merchant", "id" => entity.id, "text" => merchant.matched}
          reasons << "approximate_merchant_name" if %w[ocr fuzzy cjk_fuzzy].include?(merchant.method)
          term_before = !merchant.at_start && !merchant.span.nil? && strong_terms.any? { |hit| hit.start < merchant.span[0] }
          gives = entity.yields || merchant.weak || entity.cat.nil? || term_before
          hint = entity.yields ? terms.rfind { |hit| !hit.payload.strong && entity.alt.include?(hit.payload.key) } : nil
          deciding = gives ? (last_term || hint) : nil
          if deciding
            evidence << {"layer" => "terms", "id" => deciding.payload.key, "text" => deciding.phrase}
            reasons << "conflicting_terms" if term_roots.size > 1
            agrees = !entity.cat.nil? && self.class.root_of(entity.cat) == self.class.root_of(deciding.payload.key)
            score = (merchant.weak && !agrees) ? term_score : [0.85, [term_score, merchant.score - 0.1].max].min # standard:disable Style/ComparableClamp
            return finish.call(Decision.new(deciding.payload.key, score, "merchant_term", self.class.unique([entity.cat] + entity.alt + term_keys, nil), false), nil, merchant)
          end
          if entity.cat.nil?
            reasons << "ambiguous_merchant"
            return finish.call(Decision.new(nil, 0, "merchant", entity.alt, false), nil, merchant)
          end
          return finish.call(Decision.new(entity.cat, merchant.score, "merchant", entity.alt, false), nil, merchant)
        end

        if last_term
          evidence << {"layer" => "terms", "id" => last_term.payload.key, "text" => last_term.phrase}
          reasons << "conflicting_terms" if term_roots.size > 1
          reasons << "unknown_merchant"
          return finish.call(Decision.new(last_term.payload.key, term_score, "term", term_keys, false), nil, nil)
        end
        return decide_semantic.call if semantic

        if normalized.processor&.implies
          reasons << "unknown_merchant"
          return finish.call(Decision.new(normalized.processor.implies, 0.75, "processor", [], false), nil, nil)
        end
        weak = terms.last
        reasons << "unknown_merchant"
        if weak
          evidence << {"layer" => "terms", "id" => weak.payload.key, "text" => weak.phrase}
          reasons << "weak_term_only"
          return finish.call(Decision.new(weak.payload.key, 0.5, "term", self.class.unique(terms.map { |hit| hit.payload.key }, nil), false), nil, nil)
        end
        finish.call(Decision.new(nil, 0, "none", [], false), nil, nil)
      end

      private

      def fetch(item, name) = item.key?(name.to_s) ? item[name.to_s] : item[name]

      # The semantic rule that holds for this line, if any, with the words that matched.
      def semantic_rule(normalized, direction, liability)
        hits = Lexicon::RULE_PHRASES.find(normalized.folded, normalized.tokens)
        return nil if hits.empty?

        words = normalized.tokens.reject { |token| Normalize.number?(token.text) }.map(&:text).join(" ")
        matched = {}
        vetoed = Set.new
        hits.each do |hit|
          if hit.payload[:veto]
            vetoed << hit.payload[:rule]
          elsif !matched.key?(hit.payload[:rule]) || hit.phrase.length > matched[hit.payload[:rule]].length
            matched[hit.payload[:rule]] = hit.phrase
          end
        end
        Lexicon::RULES.each_with_index do |rule, index|
          text = matched[index]
          next if text.nil? || vetoed.include?(index)
          next if rule.dir != "any" && rule.dir != direction
          next if if rule.account == "liability"
                    !liability
                  else
                    ((rule.account == "asset") ? liability : false)
                  end
          next if rule.whole && rule.any_folded.none? { |phrase| phrase == words }

          return {rule: rule, text: text}
        end
        nil
      end

      # Descriptive terms outside the merchant's own name; a longer phrase replaces the shorter ones inside it.
      def term_hits(normalized, merchant)
        span = merchant&.span
        hits = Lexicon::TERMS.find(normalized.folded, normalized.tokens)
          .select { |hit| hit.start >= normalized.merchant_start && !(span && hit.start < span[1] && hit.stop > span[0]) }
        hits
          .reject { |hit| hits.any? { |other| !other.equal?(hit) && other.start <= hit.start && other.stop >= hit.stop && other.stop - other.start > hit.stop - hit.start } }
          .each_with_index.sort_by { |hit, index| [hit.start, -hit.stop, index] }.map(&:first)
      end
    end
  end
end
