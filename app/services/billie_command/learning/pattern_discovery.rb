module BillieCommand
  module Learning
    # Finds recurring language patterns in sanitized samples (Phase 7.4): groups templates by intent and locale,
    # deduplicates by template digest, discovers which slots a pattern uses, reports conflicts (one template, two
    # intents) and negative examples, and proposes literal keywords that distinguish one intent from the others and
    # are not yet known to the active rules. Works on templates only (never raw text).
    class PatternDiscovery
      Group = Data.define(:intent, :locale, :templates, :slots, :count)
      Report = Data.define(:groups, :conflicts, :negatives, :keywords)
      MIN_SUPPORT = 3
      MAX_KEYWORDS = 8

      def initialize(samples, known_keywords: [])
        @samples = samples.to_a
        @known = known_keywords.map(&:downcase).to_set
      end

      def call
        positives = @samples.reject(&:negative)
        by_digest = positives.group_by(&:template_digest)
        conflicts = by_digest.select { |_d, list| list.map(&:intent).uniq.size > 1 }
          .map { |digest, list| {"digest" => digest, "template" => list.first.template, "intents" => list.map(&:intent).uniq.sort} }
        conflicting = conflicts.map { |c| c["digest"] }
        unique = by_digest.except(*conflicting).map { |_d, list| list.first }
        groups = unique.group_by { |s| [s.intent, s.locale] }.map do |(intent, locale), list|
          Group.new(intent: intent, locale: locale, templates: list.map(&:template).uniq.first(50), slots: list.flat_map { |s| Array(s.slots) }.tally, count: list.size)
        end
        negatives = @samples.select(&:negative).map(&:template).uniq.first(100)
        Report.new(groups: groups, conflicts: conflicts, negatives: negatives, keywords: keywords(unique, negatives))
      end

      private

      # Terms (CJK 2–4-grams, Latin words/bigrams) frequent in one intent's templates, rare elsewhere, absent from
      # negatives and not already a keyword of an active rule.
      def keywords(samples, negatives)
        by_intent = samples.group_by(&:intent).transform_values { |list| list.map { |s| terms(s.template) } }
        negative_terms = negatives.flat_map { |t| terms(t) }.to_set
        by_intent.to_h do |intent, docs|
          counts = docs.flat_map(&:uniq).tally
          others = (by_intent.keys - [intent]).flat_map { |other| by_intent[other].flat_map(&:uniq) }.tally
          picked = counts.select { |term, n| n >= MIN_SUPPORT && others.fetch(term, 0).zero? && !negative_terms.include?(term) && !@known.include?(term) }
            .sort_by { |term, n| [-n, -term.length, term] }.map(&:first)
          # Prefer longer terms; drop terms contained in a longer picked term (avoid trivial variants).
          kept = []
          picked.each { |term| kept << term unless kept.any? { |k| k.include?(term) || term.include?(k) } }
          [intent, kept.first(MAX_KEYWORDS)]
        end.reject { |_intent, list| list.empty? }
      end

      def terms(template)
        text = template.downcase.gsub(/\[[a-z_]+\]/, " ")
        out = []
        text.scan(/\p{Han}+/).each { |run| (2..4).each { |n| run.each_char.each_cons(n) { |c| out << c.join } } }
        words = text.scan(/[a-z']{3,}/) - %w[the and for with my your this that what how]
        out.concat(words)
        words.each_cons(2) { |pair| out << pair.join(" ") }
        out.select { |t| t.length.between?(2, SystemOne::RuleDefinition::MAX_KEYWORD_LENGTH) }
      end
    end
  end
end
