module BillieCommand
  # Unicode and spacing normalization that never changes meaning: NFKC (full-width digits and letters
  # become ASCII, so "６．５" reads 6.5), full-width punctuation to ASCII where it is only punctuation,
  # control characters removed, whitespace collapsed. Currency words are left as typed (the parser and
  # the model read them); the original input is kept alongside.
  module Normalizer
    PUNCTUATION = {"，" => ", ", "。" => ". ", "：" => ": ", "；" => "; ", "？" => "?", "！" => "!", "（" => "(", "）" => ")", "￥" => "¥", "＄" => "$", "、" => ", "}.freeze

    module_function

    def call(input, preserve_spelling: false)
      text = input.to_s
      text = text.unicode_normalize(:nfkc) unless preserve_spelling
      text = text.gsub(/[\u0000-\u0008\u000B-\u001F\u007F​-‏ -‮⁠-⁯﻿]/, "")
      PUNCTUATION.each { |from, to| text = text.gsub(from, to) } unless preserve_spelling
      text.gsub(/\s+/, " ").strip
    rescue ArgumentError, Encoding::CompatibilityError
      ""
    end
  end
end
