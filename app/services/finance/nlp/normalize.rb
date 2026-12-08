module Finance
  module Nlp
    # Port of packages/finance-core/src/nlp/normalize.ts: a transaction description taken apart into channel,
    # processor, merchant text, store number, region and reference codes. The original is never changed.
    module Normalize
      MAX_DESCRIPTION = 512

      Normalized = Struct.new(:original, :clean, :folded, :tokens, :merchant_start, :boundaries, :channel, :processor, :merchant_text,
        :store_number, :region, :references, :truncated, :instruction_text, :steps)

      STATES = Set.new("al ak az ar ca co ct de fl ga hi id il in ia ks ky la me md ma mi mn ms mo mt ne nv nh nj nm ny nc nd oh ok or pa ri sc sd tn tx ut vt va wa wv wi wy dc " \
        "on qc bc ab mb sk ns nb nl pe".split(" ")).freeze
      COUNTRIES = Set.new("us usa gb uk jp cn hk tw sg au nz ca mx de fr es it nl ie kr in br my th ph id".split(" ")).freeze
      FILLER = Set.new("www com net org inc llc ltd co corp the of and at in on to from for online web id ppd card ref help http https".split(" ")).freeze

      # JavaScript's \s: Ruby's is ASCII-only.
      WS = '\t\n\v\f\r    -     　﻿'.freeze
      WS_RUN = /[#{WS}]+/
      WS_EDGES = /\A[#{WS}]+|[#{WS}]+\z/
      CONTROL = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}]+/
      NUMBER = /\A[0-9]+\z/
      END_MARK = "[.!?;。！？；]".freeze
      TO_END = "[^.!?;。！？；]*".freeze
      # JavaScript's \b is ASCII-only.
      WORD_BEFORE = "(?<![A-Za-z0-9_])".freeze
      WORD_AFTER = "(?![A-Za-z0-9_])".freeze
      ROLE = "\\A[#{WS}]*(?:system|assistant|user|human|developer|instructions?|prompt)[#{WS}]*[:：]#{TO_END}#{END_MARK}?".freeze

      INSTRUCTIONS = [
        Regexp.new(ROLE, Regexp::IGNORECASE),
        Regexp.new(ROLE, Regexp::IGNORECASE),
        Regexp.new("#{WORD_BEFORE}(?:ignore|disregard|forget|override)[#{WS}]+(?:all[#{WS}]+|any[#{WS}]+|the[#{WS}]+|your[#{WS}]+)*" \
          "(?:previous|prior|above|earlier|preceding)#{WORD_AFTER}#{TO_END}#{END_MARK}?", Regexp::IGNORECASE),
        Regexp.new("#{WORD_BEFORE}(?:classify|categori[sz]e|label)[#{WS}]+(?:this|it|the[#{WS}]+transaction)#{WORD_AFTER}#{TO_END}#{END_MARK}?", Regexp::IGNORECASE),
        /(?:忽略|无视|無視)(?:以上|之前|上述|前面)[^.!?;。！？；]*[.!?;。！？；]?/,
        Regexp.new("(?:请|請)?(?:将|將|把)?(?:此|这笔|這筆|本)?(?:交易)?(?:分类|分類|归类|歸類|标记|標記)(?:为|為|成)[^#{WS}.!?。！？]*[.!?。！？]?")
      ].freeze
      KEY_LITERAL = /[a-zA-Z_]+\.[a-zA-Z_]+/

      module_function

      def number?(text) = NUMBER.match?(text)

      # A reference code: letters and digits mixed ("2k4tt91a0", "f12544", "q35"), not a word.
      def code?(text)
        text.match?(/[0-9]/) && text.match?(/[a-z]/) &&
          (text.length >= 5 || text.match?(/\A[a-z]{1,2}[0-9]{2,}\z/) || text.match?(/\A[0-9]{2,}[a-z]{1,2}\z/) ||
            text.length.between?(4, text.count("0-9") * 2))
      end

      def js_trim(text) = text.gsub(WS_EDGES, "")

      # Removes characters that are never part of a description and bounds its length.
      def clean_description(original)
        collapsed = js_trim(original.gsub(CONTROL, " ").gsub(WS_RUN, " "))
        chars = collapsed.chars
        if chars.length > MAX_DESCRIPTION
          {clean: js_trim(chars.first(MAX_DESCRIPTION).join), truncated: true}
        else
          {clean: collapsed, truncated: false}
        end
      end

      # `clean` without text addressed to a classifier, and whether anything was left out.
      def without_instructions(clean)
        keys = Lexicon::CATEGORY_KEYS
        text = clean.gsub(KEY_LITERAL) { |word| keys.include?(word.downcase) ? " " : word }
        4.times do
          before = text
          INSTRUCTIONS.each { |pattern| text = text.sub(pattern, " ") }
          break if text == before
        end
        (text == clean) ? {text: clean, removed: false} : {text: js_trim(text.gsub(WS_RUN, " ")), removed: true}
      end

      def description(original)
        original = "" unless original.is_a?(String)
        steps = []
        cleaned = clean_description(original)
        clean = cleaned[:clean]
        truncated = cleaned[:truncated]
        steps << (truncated ? "cleaned and truncated" : "cleaned") if clean != original
        folded = +""
        stars = []
        lookup = without_instructions(clean)
        steps << "instruction-like text ignored" if lookup[:removed]
        lookup[:text].split("*", -1).each_with_index do |part, index|
          piece = Fold.fold(part)
          stars << folded.length if index > 0
          folded << (folded.empty? ? "" : " ") << piece unless piece.empty?
        end
        tokens = Fold.tokenize(folded)

        merchant_start = 0
        boundaries = [0]
        channel = nil
        processor = nil
        4.times do
          rest = folded[merchant_start..]
          star = stars.find { |offset| offset > merchant_start }
          before_star = star.nil? ? nil : folded[merchant_start...star].strip
          match = Lexicon::PREFIXES.find do |entry|
            form = entry.form
            if entry.prefix.type == "processor" && !processor.nil?
              false
            elsif entry.star
              before_star == form
            elsif entry.cjk
              rest.start_with?(form) && rest.length > form.length
            else
              rest.start_with?("#{form} ") && rest.length > form.length + 1
            end
          end
          break unless match

          merchant_start = match.star ? star : merchant_start + match.form.length
          merchant_start += 1 while folded[merchant_start] == " "
          boundaries << merchant_start
          if match.prefix.type == "channel"
            channel ||= match.prefix.id
            steps << "channel #{match.prefix.id}: \"#{match.form}\""
          else
            processor = match.prefix
            steps << "processor #{match.prefix.id}: \"#{match.form}\""
          end
        end

        merchant_tokens = tokens.select { |token| token.start >= merchant_start }
        references = tokens.select { |token| (number?(token.text) && token.text.length >= 4) || code?(token.text) }.map(&:text)
        store_match = clean.match(/##{"[#{WS}]"}?([0-9]{2,})/)
        store_number = store_match && store_match[1]
        region = nil
        words = merchant_tokens.reject { |token| number?(token.text) || code?(token.text) }.map(&:text)
        if words.length >= 3
          last = words.last
          if STATES.include?(last) || COUNTRIES.include?(last)
            region = last.upcase
            words.pop
            steps << "region #{region}"
          end
        end
        steps << "store number #{store_number}" if store_number
        steps << "references #{references.length}" unless references.empty?
        merchant_text = words.reject { |word| FILLER.include?(word) }.join(" ")
        Normalized.new(original, clean, folded, tokens, merchant_start, boundaries, channel, processor, merchant_text, store_number, region,
          references, truncated, lookup[:removed], steps)
      end
    end
  end
end
