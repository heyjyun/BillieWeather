module Finance
  module Nlp
    # Port of packages/finance-core/src/nlp/fold.ts, line for line: text folding (lexicon rule F1), phrase
    # matching, OCR skeletons and edit distance. Replays fixtures/nlp/engine-cases.json.
    module Fold
      CJK = '\p{Han}\p{Hiragana}\p{Katakana}\p{Hangul}'.freeze
      CJK_CHAR = /[#{CJK}]/
      CJK_THEN_LATIN = /([#{CJK}ー])(?=[a-z0-9])/
      LATIN_THEN_CJK = /([a-z0-9])(?=[#{CJK}])/
      MARKS = /[̀-ͯ]/
      APOSTROPHES = /['’`´]/
      AMPERSAND = /([a-z0-9])&(?=[a-z0-9])/
      NOT_ALNUM = /[^\p{L}\p{N}]+/
      LETTER_THEN_DIGITS = /([a-z])(?=[0-9]{4})/
      DIGITS_THEN_LETTER = /([0-9]{4})(?=[a-z])/

      Token = Struct.new(:text, :start, :stop)
      Hit = Struct.new(:start, :stop, :phrase, :payload)

      module_function

      def fold(text)
        text.unicode_normalize(:nfkc).downcase.unicode_normalize(:nfd).gsub(MARKS, "").unicode_normalize(:nfc)
          .gsub(APOSTROPHES, "")
          .gsub(AMPERSAND, '\1')
          .gsub(NOT_ALNUM, " ")
          .gsub(CJK_THEN_LATIN, '\1 ')
          .gsub(LATIN_THEN_CJK, '\1 ')
          .gsub(LETTER_THEN_DIGITS, '\1 ')
          .gsub(DIGITS_THEN_LETTER, '\1 ').squeeze(" ")
          .strip
      end

      def cjk?(text) = CJK_CHAR.match?(text)

      # The words of a folded string with their character offsets.
      def tokenize(folded)
        tokens = []
        offset = 0
        folded.split(" ", -1).each do |text|
          tokens << Token.new(text, offset, offset + text.length) unless text.empty?
          offset += text.length + 1
        end
        tokens
      end

      # Letters and digits only: "trader joes" -> "traderjoes".
      def compact(folded) = folded.delete(" ")

      CONFUSIONS = {"0" => "o", "1" => "l", "i" => "l", "5" => "s", "8" => "b", "7" => "t", "2" => "z", "6" => "g", "9" => "g"}.freeze
      CONFUSION_PATTERN = /[01i578269]/

      # A compact string with the characters OCR confuses mapped to one representative.
      def ocr_skeleton(compacted)
        compacted.gsub(CONFUSION_PATTERN, CONFUSIONS).gsub("rn", "m").gsub("vv", "w")
      end

      # Optimal string alignment distance, capped at limit + 1.
      def edit_distance(left, right, limit)
        a = left.chars
        b = right.chars
        return limit + 1 if (a.length - b.length).abs > limit

        previous2 = []
        previous = Array.new(b.length + 1) { |index| index }
        (1..a.length).each do |i|
          current = [i]
          best = i
          (1..b.length).each do |j|
            cost = (a[i - 1] == b[j - 1]) ? 0 : 1
            value = [previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost].min
            value = [value, previous2[j - 2] + 1].min if i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1]
            current << value
            best = value if value < best
          end
          return limit + 1 if best > limit

          previous2 = previous
          previous = current
        end
        [previous[b.length], limit + 1].min
      end

      # A set of lexicon phrases searchable in a folded string. A Latin phrase matches whole words in sequence;
      # a phrase containing CJK text matches as a substring.
      class PhraseSet
        attr_reader :size

        def initialize
          @latin = {}
          @cjk = {}
          @cjk_lengths = []
          @size = 0
        end

        # Adds a phrase as people write it. Returns its folded form ("" when nothing is left to match).
        def add(raw, payload)
          phrase = Fold.fold(raw)
          return phrase if phrase.empty?

          @size += 1
          if Fold.cjk?(phrase)
            (@cjk[phrase] ||= []) << {phrase: phrase, payload: payload}
            @cjk_lengths = (@cjk_lengths + [phrase.length]).sort.reverse unless @cjk_lengths.include?(phrase.length)
          else
            words = phrase.split(" ")
            (@latin[words[0]] ||= []) << {words: words, phrase: phrase, payload: payload}
          end
          phrase
        end

        # Every occurrence, in the order found.
        def find(folded, tokens)
          hits = []
          tokens.each_with_index do |token, index|
            candidates = @latin[token.text]
            next unless candidates

            candidates.each do |candidate|
              words = candidate[:words]
              count = words.length
              next if index + count > tokens.length

              same = true
              (1...count).each do |offset|
                if tokens[index + offset].text != words[offset]
                  same = false
                  break
                end
              end
              hits << Hit.new(token.start, tokens[index + count - 1].stop, candidate[:phrase], candidate[:payload]) if same
            end
          end
          if !@cjk_lengths.empty? && Fold.cjk?(folded)
            total = folded.length
            (0...total).each do |start|
              next if folded[start] == " "

              @cjk_lengths.each do |length|
                next if start + length > total

                found = @cjk[folded[start, length]]
                found&.each { |entry| hits << Hit.new(start, start + length, entry[:phrase], entry[:payload]) }
              end
            end
          end
          hits
        end
      end
    end
  end
end
