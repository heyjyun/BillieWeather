module BillieCommand
  module Handlers
    # One of the person's own recurring rules (周期记账), identified by name/merchant text or an id
    # ("rule_id" clarification answer). More than one candidate -> the person chooses; none -> a
    # clarification listing their rules. Never acts on a guess. Mirrors SingleTransaction.
    module SingleRecurringRule
      private

      def find_one(step)
        text = step.params["rule"]
        if text.present? && text.to_s.match?(/\A\d+\z/)
          rule = Finance::RecurringRule.where(user_id: user.id).find_by(id: text)
          return [rule, nil] if rule
        end
        candidates = matching_rules(text)
        return [candidates.first, nil] if candidates.one?
        code = candidates.empty? ? "recurring_rule_not_found" : "recurring_rule_ambiguous"
        [nil, clarification("rule", code, options: candidates.map { |rule| rule_option(rule) })]
      end

      def matching_rules(text)
        scope = Finance::RecurringRule.where(user_id: user.id)
        return scope.order(:next_on, :name).to_a if text.blank?
        like = "%#{ActiveRecord::Base.sanitize_sql_like(text.to_s.strip)}%"
        found = scope.where("name ILIKE :q OR template ->> 'merchant_name' ILIKE :q", q: like).order(:next_on, :name).to_a
        found.presence || loose_matches(text.to_s, scope.order(:next_on, :name).to_a)
      end

      # Words that say "a recurring charge" without naming one ("Netflix subscription", "每月房租", "Spotify会员").
      RULE_GENERIC = /(?<![a-z])(?:subscriptions?|plan|bill|payments?|fees?|monthly|yearly|annual|recurring|the|my)(?![a-z])|订阅|訂閱|会员|會員|月费|月費|年费|年費|账单|帳單|自动扣款|自動扣款|每个月|每個月|每月|每年/i

      # When the whole text is not part of a rule's name or merchant: drop generic words and repetitions, then
      # keep the rules sharing the most words with what is left (one-letter typos allowed in longer words).
      def loose_matches(text, rules)
        rest = text.unicode_normalize(:nfkc).downcase.gsub(RULE_GENERIC, " ").gsub(/(\p{Han}{2,}?)\1+/, '\1').squish
        return [] if rest.empty?
        words = rest.scan(/\p{Han}+|[\p{L}\p{N}+]+/).uniq.reject { |word| word.length < (word.match?(/\p{Han}/) ? 2 : 3) }
        return [] if words.empty?
        scored = rules.map do |rule|
          haystack = [rule.name, (rule.template["merchant_name"] if rule.template.is_a?(Hash))].compact.join(" ").unicode_normalize(:nfkc).downcase
          vocabulary = haystack.scan(/[\p{L}\p{N}+]+/)
          hits = words.count do |word|
            haystack.include?(word) || (word.length >= 5 && word.match?(/\A[a-z]+\z/) && vocabulary.any? { |known| one_letter_apart?(word, known) })
          end
          [rule, hits]
        end
        best = scored.map(&:last).max.to_i
        best.zero? ? [] : scored.select { |_, hits| hits == best }.map(&:first)
      end

      def one_letter_apart?(a, b)
        return false if (a.length - b.length).abs > 1 || a == b
        a, b = b, a if a.length > b.length
        i = 0
        i += 1 while i < a.length && a[i] == b[i]
        (a.length == b.length) ? a[i + 1..] == b[i + 1..] : a[i..] == b[i + 1..]
      end

      def rule_option(rule)
        amount = rule.template.is_a?(Hash) ? rule.template["amount"] : nil
        {value: rule.id.to_s, label: rule.name, sub: rule.upcoming(1).first&.iso8601,
         amount: amount.present? ? money(BigDecimal(amount.to_s)) : nil}.compact
      end
    end
  end
end
