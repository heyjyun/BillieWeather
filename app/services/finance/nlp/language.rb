module Finance
  module Nlp
    # Port of packages/finance-core/src/nlp/language.ts, line for line. Replays fixtures/nlp/language-cases.json.
    # `lang` is the original en/zh/mixed class (unchanged); `language` is the finer code (ADR-007).
    module Language
      CJK_ANY = /[\p{Han}\p{Hiragana}\p{Katakana}\p{Hangul}]/
      KANA = /[\p{Hiragana}\p{Katakana}ー]/
      HANGUL = /\p{Hangul}/
      HAN = /\p{Han}/
      LATIN_RUN = /[A-Za-z]{2,}/
      LATIN = /\p{Latin}/
      CYRILLIC = /\p{Cyrillic}/
      ARABIC = /\p{Arabic}/
      LETTER = /\p{L}/

      SIMPLIFIED_ONLY = "们这国发务对货银买钱费账单车边关时电话说请还没认让现优惠结换项应开厅馆饭门问间场报阅书业".chars.to_set.freeze
      TRADITIONAL_ONLY = "們這國發務對貨銀買錢費賬單車邊關時電話說請還沒認讓現優惠結換項應開廳館飯門問間場報閱書業".chars.to_set.freeze

      module_function

      def detect(text)
        lang = CJK_ANY.match?(text) ? (LATIN_RUN.match?(text) ? "mixed" : "zh") : "en"
        return { lang: lang, script: "kana", language: "ja" } if KANA.match?(text)
        return { lang: lang, script: "hangul", language: "ko" } if HANGUL.match?(text)

        if HAN.match?(text)
          chars = text.chars
          simplified = chars.any? { |char| SIMPLIFIED_ONLY.include?(char) }
          traditional = chars.any? { |char| TRADITIONAL_ONLY.include?(char) }
          language = simplified == traditional ? "zh" : (simplified ? "zh-Hans" : "zh-Hant")
          return { lang: lang, script: "han", language: language }
        end
        return { lang: lang, script: "latin", language: "latin" } if LATIN.match?(text)
        return { lang: lang, script: "cyrillic", language: "cyrillic" } if CYRILLIC.match?(text)
        return { lang: lang, script: "arabic", language: "arabic" } if ARABIC.match?(text)
        return { lang: lang, script: "other", language: "other" } if LETTER.match?(text)

        { lang: lang, script: "none", language: "und" }
      end
    end
  end
end
