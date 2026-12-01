module BillieCommand
  module SystemOne
    # Layer 3 — lightweight semantic matching on the CPU, no model download, no external API: TF-IDF weighted
    # character bigrams (Chinese) and word uni/bigrams (Latin), cosine similarity against exemplar phrases of
    # READ-ONLY intents. It only chooses among questions and navigation-free queries; it can never produce a data
    # change (mutations need a complete deterministic rule match, then validation and confirmation).
    class SemanticMatcher
      THRESHOLD = 0.42
      MARGIN = 0.08

      Hit = Data.define(:intent, :score, :margin)

      def initialize(exemplars) # {intent => [phrases]}
        @docs = exemplars.flat_map { |intent, phrases| phrases.map { |phrase| [intent, terms(phrase)] } }
        df = Hash.new(0)
        @docs.each { |_intent, t| t.keys.uniq.each { |term| df[term] += 1 } }
        @idf = df.transform_values { |count| Math.log((1 + @docs.size).fdiv(1 + count)) + 1 }
        @vectors = @docs.map { |intent, t| [intent, weigh(t)] }
      end

      def match(text)
        query = weigh(terms(text))
        return nil if query.empty?
        best = Hash.new(0.0)
        @vectors.each do |intent, vector|
          score = cosine(query, vector)
          best[intent] = score if score > best[intent]
        end
        ranked = best.sort_by { |_intent, score| -score }
        top, second = ranked[0], ranked[1]
        return nil unless top
        margin = top[1] - (second ? second[1] : 0.0)
        (top[1] >= THRESHOLD && margin >= MARGIN) ? Hit.new(intent: top[0], score: top[1].round(3), margin: margin.round(3)) : nil
      end

      private

      def terms(text)
        normalized = Normalizer.call(text).downcase.gsub(/\d+([.,]\d+)?/, " 0 ")
        counts = Hash.new(0)
        normalized.scan(/\p{Han}+/).each { |run|
          run.each_char.each_cons(2) { |pair| counts[pair.join] += 1 }
          counts[run] += 1 if run.length == 1
        }
        words = normalized.scan(/[a-z']+/)
        words.each { |word| counts[word] += 1 }
        words.each_cons(2) { |pair| counts[pair.join(" ")] += 1 }
        counts
      end

      def weigh(counts)
        counts.each_with_object({}) { |(term, count), out| out[term] = count * @idf.fetch(term, 0.0) if @idf.key?(term) }
      end

      def cosine(a, b)
        dot = a.sum { |term, weight| weight * b.fetch(term, 0.0) }
        return 0.0 if dot.zero?
        dot / (Math.sqrt(a.values.sum { |v| v * v }) * Math.sqrt(b.values.sum { |v| v * v }))
      end
    end
  end
end
