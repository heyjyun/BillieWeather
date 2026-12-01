require "digest"

module BillieCommand
  module Learning
    # Turns a command into a generalized template before it can become a learning sample (Phase 7.3):
    #   "昨天在星巴克花了12.5美元，用Chase尾号1234的信用卡。" → "[relative_date] 在 [merchant] 花了 [amount] [currency] ,用 [account_reference] 的信用卡."
    # Amounts, currencies, dates, account names/aliases/tails/numbers, merchants, emails, phone numbers and long
    # digit runs are replaced by typed placeholders. Placeholder substitution alone is NOT a guarantee of
    # anonymity: #call returns nil (the sample is dropped) when the residual check still finds something that
    # could identify a person (long digit runs, emails, URLs, the person's account names, long free text).
    class Sanitizer
      EMAIL = /[\w.+-]+@[\w-]+(\.[\w-]+)+/
      URL = %r{https?://\S+|www\.\S+}i
      PHONE = /(?<!\d)(\+?\d[\d\s-]{8,}\d)(?!\d)/
      CARD_TAIL = /(尾号|尾號|ending\s*in|ending|last\s*4|••+|x{2,})\s*\d{2,}/i
      ISO_DATE = /\d{4}-\d{1,2}-\d{1,2}/
      CN_DATE = /\d{1,2}\s*月\s*\d{1,2}\s*[日号號]/
      SLASH_DATE = %r{(?<!\d)\d{1,2}/\d{1,2}(/\d{2,4})?(?!\d)}
      LONG_DIGITS = /\d{4,}/
      MAX_LENGTH = 160

      Result = Data.define(:template, :slots, :digest)

      # account_names: the person's own account names and aliases (removed, never kept).
      def initialize(account_names: [])
        @account_names = account_names.map { |n| n.to_s.strip }.reject { |n| n.length < 2 }.sort_by { |n| -n.length }
      end

      def call(text)
        source = Normalizer.call(text).first(Protocol::MAX_INPUT)
        return nil if source.empty?
        slots = []
        out = source.dup
        sub = ->(pattern, placeholder) {
          out = out.gsub(pattern) {
            slots << placeholder
            " [#{placeholder}] "
          }
        }
        sub.call(EMAIL, "email")
        sub.call(URL, "url")
        sub.call(CARD_TAIL, "account_reference")
        sub.call(ISO_DATE, "date")
        sub.call(CN_DATE, "date")
        sub.call(SLASH_DATE, "date")
        @account_names.each { |name| sub.call(/#{Regexp.escape(name)}/i, "account_reference") }
        out = replace_amounts(out, slots)
        sub.call(PHONE, "number")
        SystemOne::Lexicon::DAYS.keys.sort_by { |w| -w.length }.each { |word| sub.call(word_pattern(word), "relative_date") }
        SystemOne::Lexicon::MERCHANT_ALIASES.keys.sort_by { |w| -w.length }.each { |word| sub.call(word_pattern(word), "merchant") }
        # Any other merchant the extractor reads in an entry ("Joe's Diner 12") is replaced too.
        features = SystemOne::Extractor.new.call(out)
        merchant = SystemOne::RuleEngine::Slots.new(features, today: Date.current).value("merchant") if features.amounts.any? || out.include?("[amount]")
        if merchant.present? && !merchant.include?("[") && !SystemOne::Lexicon::CATEGORY_WORDS.key?(merchant.downcase)
          merchant.split(/\s+/).each { |part| sub.call(word_pattern(part), "merchant") if part.length >= 2 && !SystemOne::Lexicon::CATEGORY_WORDS.key?(part.downcase) }
        end
        sub.call(LONG_DIGITS, "number")
        template = out.gsub(/\s+/, " ").strip
        return nil unless safe?(template)
        Result.new(template: template, slots: slots.uniq, digest: Digest::SHA256.hexdigest(template.downcase))
      end

      # The residual privacy check.
      def safe?(template)
        stripped = template.gsub(/\[[a-z_]+\]/, "")
        return false if stripped.match?(/\d{3,}/) || stripped.match?(EMAIL) || stripped.match?(URL)
        return false if @account_names.any? { |name| stripped.downcase.include?(name.downcase) }
        return false if stripped.length > MAX_LENGTH
        true
      end

      private

      # Amounts (with their currency words) as found by the System 1 extractor.
      def replace_amounts(text, slots)
        amounts = SystemOne::Extractor.new.call(text).amounts
        out = text.dup
        amounts.sort_by(&:from).reverse_each do |amount|
          next unless amount.from >= 0 && amount.to <= out.length && amount.from < amount.to
          placeholder = amount.currency_word ? " [amount] [currency] " : " [amount] "
          slots << "amount"
          slots << "currency" if amount.currency_word
          out[amount.from...amount.to] = placeholder
        end
        out
      end

      def word_pattern(word)
        (word.match?(/\A[\x20-\x7e]+\z/) && word.match?(/[a-z]/i)) ? /(?<![a-z])#{Regexp.escape(word)}(?![a-z])/i : /#{Regexp.escape(word)}/
      end
    end
  end
end
