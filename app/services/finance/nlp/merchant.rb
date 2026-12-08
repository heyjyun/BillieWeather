module Finance
  module Nlp
    # Port of packages/finance-core/src/nlp/merchant.ts: which business a normalized description names.
    module Merchant
      Match = Struct.new(:entity, :name, :method, :score, :matched, :at_start, :span, :distance, :weak)
      Window = Struct.new(:text, :span, :first, :words)

      SCORE = {name: 0.95, name_elsewhere: 0.85, weak_name: 0.75, compact: 0.9, ocr: 0.85, fuzzy1: 0.72, fuzzy2: 0.6, cjk_fuzzy: 0.72, cjk_fuzzy_short: 0.6}.freeze
      LEADING_HAN = /\A\p{Han}+/
      DIGIT_INSIDE = /[a-z][0-9]+[a-z]/

      module_function

      def titleize(text) = text.gsub(/(\A|[ \-\/.])([a-z])/) { "#{$1}#{$2.upcase}" }

      def build(name, method, score, at_start, span, distance = 0)
        Match.new(name.entity, name.entity.group ? titleize(name.brand) : name.entity.name, method, score, name.raw, at_start, span, distance, name.weak)
      end

      # Lexicon names found in the description, best first: strong before weak, then at the start, longer, earlier.
      def name_hits(normalized)
        boundaries = normalized.boundaries
        hits = Lexicon::ENTITY_NAMES.find(normalized.folded, normalized.tokens)
          .select { |hit| !hit.payload.weak || boundaries.include?(hit.start) }
        hits.each_with_index.sort_by do |hit, index|
          [hit.payload.weak ? 1 : 0, boundaries.include?(hit.start) ? 0 : 1, -(hit.stop - hit.start), hit.start, hit.payload.entity.id, index]
        end.map(&:first)
      end

      def resolve(normalized)
        hit = name_hits(normalized).first
        if hit
          at_start = normalized.boundaries.include?(hit.start)
          return build(hit.payload, "weak_name", SCORE[:weak_name], true, [hit.start, hit.stop]) if hit.payload.weak

          return build(hit.payload, "name", at_start ? SCORE[:name] : SCORE[:name_elsewhere], at_start, [hit.start, hit.stop])
        end
        words = normalized.tokens.select { |token| token.start >= normalized.merchant_start && !Normalize.number?(token.text) }.first(4)
        windows = []
        (0...[words.length, 2].min).each do |start|
          (1..3).each do |count|
            break unless start + count <= words.length

            windows << Window.new(words[start, count].map(&:text).join, [words[start].start, words[start + count - 1].stop], start == 0, count)
          end
        end
        windows.each do |window|
          next if window.text.length < Lexicon::MIN_COMPACT

          name = Lexicon::COMPACT_NAMES[window.text]
          return build(name, "compact", name.weak ? SCORE[:weak_name] : SCORE[:compact], window.first, window.span) if name && (!name.weak || window.first)
        end
        windows.each do |window|
          next if window.text.length < Lexicon::MIN_COMPACT

          name = Lexicon::SKELETON_NAMES[Fold.ocr_skeleton(window.text)]
          return build(name, "ocr", SCORE[:ocr], window.first, window.span) if name
        end
        first = windows[0]
        if first && first.words == 1 && first.text.length >= Lexicon::MIN_SHORT_SKELETON && first.text.length < Lexicon::MIN_COMPACT && DIGIT_INSIDE.match?(first.text)
          name = Lexicon::SHORT_SKELETON_NAMES[Fold.ocr_skeleton(first.text)]
          return build(name, "ocr", SCORE[:ocr], true, first.span) if name
        end
        lead = LEADING_HAN.match(normalized.folded[normalized.merchant_start..])&.[](0) || ""
        Lexicon::CJK_WILD_LENGTHS.each do |length|
          next if lead.length < length || (length == 3 && lead.length != 3)

          chars = lead[0, length].chars
          found = nil
          several = false
          length.times do |index|
            name = Lexicon::CJK_WILD[(chars[0, index] + ["?"] + chars[(index + 1)..]).join]
            next unless name

            several = true if found && found.entity.id != name.entity.id
            found ||= name
          end
          if found && !several
            return build(found, "cjk_fuzzy", (length == 3) ? SCORE[:cjk_fuzzy_short] : SCORE[:cjk_fuzzy], true,
              [normalized.merchant_start, normalized.merchant_start + length], 1)
          end
        end
        best = nil
        tied = false
        windows.each do |window|
          next if !window.first || window.text.length < Lexicon::MIN_FUZZY || window.text.match?(/[0-9]/)

          (Lexicon::FUZZY_NAMES[Fold.ocr_skeleton(window.text)[0]] || []).each do |candidate|
            next if window.words > 1 && candidate.words < window.words

            same_length = candidate.text.length == window.text.length
            limit = if same_length
              (window.text.length >= 11) ? 2 : 1
            else
              (window.text.length >= 9) ? 1 : 0
            end
            next if limit == 0 || (candidate.text.length - window.text.length).abs > 1

            distance = Fold.edit_distance(window.text, candidate.text, limit)
            next if distance > limit

            if best.nil? || distance < best[:distance]
              best = {name: candidate.name, distance: distance, span: window.span}
              tied = false
            elsif distance == best[:distance] && candidate.name.entity.id != best[:name].entity.id
              tied = true
            end
          end
        end
        return build(best[:name], "fuzzy", (best[:distance] == 1) ? SCORE[:fuzzy1] : SCORE[:fuzzy2], true, best[:span], best[:distance]) if best && !tied

        nil
      end

      # A display name for a merchant the lexicon does not know: the first words of the merchant text.
      def unknown_name(normalized)
        text = normalized.merchant_text.split(" ").reject(&:empty?).first(3).join(" ")
        (Fold.compact(text).length >= 2) ? titleize(text) : nil
      end
    end
  end
end
