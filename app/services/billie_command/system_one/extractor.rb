require "bigdecimal"

module BillieCommand
  module SystemOne
    # Layer 1 — deterministic parsing. Turns a normalized command into typed features: amounts with their
    # currency, date, period, verbs, negation/question/hypothetical/quotation/correction signals, account and
    # category mentions, page, and the leftover text (merchant/description). Pure and side-effect free: the only
    # inputs are the text and the person's own entity names. Bounded: input ≤ 500 chars, fixed patterns.
    class Extractor
      Amount = Data.define(:value, :currency, :currency_word, :from, :to)
      Features = Data.define(:text, :lowered, :amounts, :date, :period, :horizon_days, :verbs, :negation, :question, :hypothetical,
        :correction, :quoted_only, :accounts, :unavailable_alias, :from_account, :to_account, :category_hint, :category_target, :page, :remainder, :segments) do
        def verb?(name) = verbs.include?(name)
        def amount = amounts.first
        def signals = [(:negation if negation), (:question if question), (:hypothetical if hypothetical), (:correction if correction), (:quoted_only if quoted_only)].compact
      end

      REGISTERED_CODES = Regexp.union(Finance::Fx::Registry::SELECTABLE)
      REGISTERED_SUFFIX = /\A(#{REGISTERED_CODES})(?![a-zA-Z])/
      NUMBER = /(?<![\d.])(\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)(?:\s*(万|萬|[kK](?![a-zA-Z])|[kK](?=#{REGISTERED_CODES}(?![a-zA-Z]))))?(?!\.?\d)/
      CURRENCY_SUFFIXES = Lexicon::CURRENCY_WORDS.keys.sort_by { |word| -word.length }.freeze
      DAYS_BY_LENGTH = Lexicon::DAYS.sort_by { |word, _| -word.length }.each(&:freeze).freeze
      PERIODS_BY_LENGTH = Lexicon::PERIODS.sort_by { |word, _| -word.length }.each(&:freeze).freeze
      CATEGORIES_BY_LENGTH = Lexicon::CATEGORY_WORDS.sort_by { |word, _| -word.length }.each(&:freeze).freeze
      RECATEGORIZE_BY_LENGTH = Lexicon::RECATEGORIZE_VERBS.sort_by { |w| -w.length }.freeze
      PAGES_BY_LENGTH = Lexicon::PAGES.sort_by { |word, _| -word.length }.each(&:freeze).freeze
      ISO_PREFIXES = (Lexicon::CURRENCY_WORDS.values.compact.uniq + %w[RMB NTD]).freeze
      PREFIX_CURRENCY = /((?<![a-z])(?:(?i:#{Regexp.union(ISO_PREFIXES).source})|#{REGISTERED_CODES})|US\$|HK\$|NT\$|\$|¥|￥|€|£|人民币)\s*\z/i
      # Numbers that are not money: day/month/year counts, dates, times, percentages, card tails, quantities of days.
      NOT_MONEY_AFTER = /\A(\s*(天|日|号|號|月|年|周|週|个月|個月|点|點|:|%|％|days?\b|weeks?\b|months?\b|years?\b|am\b|pm\b|次|个|個|号码|位)|[-\/]\d)/i
      NOT_MONEY_BEFORE = /(#{Execution::EntityResolver::ACCOUNT_ENDING_PREFIX}|•+|\d+[-\/]|过去|過去|最近|未来|未來|next|past|last|前)\s*\z/i

      REMAINDER_NOISE = (Lexicon::FILLERS + Lexicon::DAYS.keys + Lexicon::PERIODS.keys +
        Lexicon::CURRENCY_WORDS.keys.select { |word| word.length > 1 }).uniq.sort_by { |word| -word.length }.map do |word|
        if word.ascii_only? && word.match?(/[a-z]/)
          /(?<![a-z])#{Regexp.escape(word)}(?![a-z])/i
        else
          word
        end
      end.freeze

      TRAILING_TRANSFER_DATE = /\s+(?:on\s+)?(?:#{Regexp.union(Lexicon::DAYS.keys)}|\d{4}-\d{1,2}-\d{1,2})\s*\z/i

      def initialize(accounts: [], aliases: {}, categories: [])
        @accounts = accounts # [{id:, names: [normalized names]}]
        @aliases = aliases   # {"小蓝卡" => account_id} (confirmed personal aliases)
        @categories = categories
      end

      def call(text)
        text = text.to_s.first(Protocol::MAX_INPUT)
        lowered = text.downcase
        neutral = lowered.gsub(Lexicon::A_NOT_A, " ") # "会不会" is a question, not a negation
        quoted = quoted_spans(text)
        amounts = extract_amounts(text, lowered)
        aliases = alias_targets(lowered)
        accounts = account_mentions(lowered, aliases)
        from_account, to_account = transfer_accounts(text, amounts)
        period, horizon = extract_period(lowered)
        Features.new(
          text: text, lowered: lowered, amounts: amounts,
          date: extract_date(lowered), period: period, horizon_days: horizon,
          verbs: verbs(without_aliases(lowered)),
          negation: Lexicon.includes_word?(neutral, Lexicon::NEGATION),
          question: Lexicon.includes_word?(lowered, Lexicon::QUESTION) || lowered.match?(Lexicon::A_NOT_A),
          hypothetical: Lexicon.includes_word?(lowered, Lexicon::HYPOTHETICAL),
          correction: Lexicon.includes_word?(lowered, Lexicon::CORRECTION),
          quoted_only: amounts.any? && amounts.all? { |a| quoted.any? { |range| range.cover?(a.from) } },
          accounts: accounts, unavailable_alias: aliases.include?(nil), from_account: from_account, to_account: to_account,
          category_hint: category_hint(lowered), category_target: category_target(lowered),
          page: page(lowered), remainder: remainder(text, amounts, accounts), segments: segments(text)
        )
      end

      # Resolve each explicitly aliased transfer leg before a raw bank name reaches the handler.
      def transfer_reference(leg)
        targets = alias_targets(leg)
        return leg if targets.empty?
        matches = account_mentions(leg, targets)
        matches.first.to_s if matches.one?
      end

      private

      def extract_amounts(text, lowered)
        found = []
        text.to_enum(:scan, NUMBER).each do
          match = Regexp.last_match
          from, to = match.begin(0), match.end(0)
          before, after = text[0...from], text[to..]
          next if after.match?(NOT_MONEY_AFTER) || before.match?(NOT_MONEY_BEFORE)
          next if after.match?(/\A\s*(年|月|日|号)/) || before.match?(/\d\s*[月\/-]\s*\z/)
          value = BigDecimal(match[1].delete(","))
          multiplier = match[2]
          value *= 10_000 if %w[万 萬].include?(multiplier)
          value *= 1000 if %w[k K].include?(multiplier)
          prefix_match = before.match(PREFIX_CURRENCY)
          prefix = prefix_match&.[](1)
          suffix_word = suffix_currency(after)
          token = prefix || suffix_word
          word = token&.downcase
          currency = word ? Lexicon::CURRENCY_WORDS.fetch(word.sub(/\A[¥￥]\z/, "¥"), nil) : nil
          currency ||= token if token && Finance::Fx::Registry::UNITS.key?(token)
          currency ||= "CNY" if %w[元 ¥ 块].include?(word) && Lexicon.includes_word?(lowered, Lexicon::CNY_CONTEXT)
          next if value.zero?
          span_from = prefix_match ? prefix_match.begin(0) : from
          span_to = suffix_word ? to + (after.length - after.lstrip.length) + suffix_word.length : to
          found << Amount.new(value: value, currency: currency, currency_word: word, from: span_from, to: span_to)
        end
        found.first(20)
      end

      def suffix_currency(after)
        tail = after.lstrip
        code = REGISTERED_SUFFIX.match(tail)
        return code[1] if code
        head = tail.downcase
        CURRENCY_SUFFIXES.find do |word|
          head.start_with?(word) && (word.match?(/[a-z]\z/) ? !head[word.length].to_s.match?(/[a-z]/) : true)
        end&.then { |word| after.lstrip[0, word.length] }
      end

      def extract_date(lowered)
        DAYS_BY_LENGTH.each { |word, value| return value if Lexicon.word_in?(lowered, word) }
        if (match = lowered.match(/(\d{4})-(\d{1,2})-(\d{1,2})/))
          return format("%04d-%02d-%02d", *match.captures.map(&:to_i))
        end
        nil
      end

      # [period, horizon_days]; a forward range ("未来90天", "next 90 days") is a forecast horizon, not a period.
      def extract_period(lowered)
        if (match = lowered.match(Lexicon::RANGE))
          count = Lexicon.number(match[2])
          unit = match[4]
          forward = match[1].match?(/未来|未來|next|接下来|接下來/i)
          days = case unit
          when /天|日|day/i then count
          when /周|週|星期|week/i then count && count * 7
          when /年|year/i then count && count * 365
          else count && count * 30
          end
          return [nil, days] if forward && days
          if count
            return ["last_3_months", nil] if count == 3 && unit.match?(/月|month/i)
            return ["last_6_months", nil] if count == 6 && unit.match?(/月|month/i)
            return ["last_30_days", nil] if count == 30 && unit.match?(/天|日|day/i)
            return ["last_90_days", nil] if count == 90 && unit.match?(/天|日|day/i)
            return ["days:#{days}", nil] if days
          end
        end
        PERIODS_BY_LENGTH.each { |word, value| return [value, nil] if Lexicon.word_in?(lowered, word) }
        [nil, nil]
      end

      # Words that contain a verb character without meaning it ("过去" is "past", not "go").
      NOT_NAVIGATION = /过去|過去|去年|回去|出去|下去|上去|失去|去掉/

      def verbs(lowered)
        navigation_text = lowered.gsub(NOT_NAVIGATION, " ")
        found = {
          expense: Lexicon::EXPENSE_VERBS, income: Lexicon::INCOME_VERBS, transfer: Lexicon::TRANSFER_VERBS,
          recategorize: Lexicon::RECATEGORIZE_VERBS, delete: Lexicon::DELETE_VERBS, update: Lexicon::UPDATE_VERBS,
          query: Lexicon::QUERY_WORDS
        }.select { |_name, words| Lexicon.includes_word?(lowered, words) }.keys
        found << :navigate if Lexicon.includes_word?(navigation_text, Lexicon::NAVIGATION_VERBS)
        found
      end

      # Account names and aliases are names, not verbs ("工资卡" is an account, not income).
      def without_aliases(lowered)
        names = @aliases.keys + @accounts.flat_map { |a| Array(a[:raw_names]) }
        names.compact.map(&:downcase).sort_by { |n| -n.length }.reduce(lowered) { |text, name| (name.length >= 2) ? text.gsub(name, " ") : text }
      end

      def alias_targets(text)
        return [] if @aliases.empty?
        compact = normalize(text)
        @aliases.select do |name, _id|
          key = normalize(name)
          key.empty? ? text.include?(name) : compact.include?(key)
        end.values
      end

      def account_mentions(lowered, aliases)
        return [] if aliases.include?(nil)
        compact = normalize(lowered)
        hits = aliases
        hits += @accounts.select { |account| account[:names].any? { |name| name.length >= 3 && compact.include?(name) } }.map { |account| account[:id] }
        if hits.empty?
          # A distinctive word of the account's name ("Chase" for "Chase Sapphire"), when it points at one account only.
          by_token = @accounts.select { |account| Array(account[:tokens]).any? { |token| Lexicon.word_in?(lowered, token) } }
          hits += by_token.map { |account| account[:id] }
        end
        if (ending = Execution::EntityResolver::ACCOUNT_ENDING.match(lowered))
          return [] if Execution::EntityResolver::ACCOUNT_ENDING.match?(lowered, ending.end(0))
          tail = ending[1]
          suffix_matches = @accounts.select { |account| account[:last4] == tail }.map { |account| account[:id] }
          hits = hits.empty? ? suffix_matches : hits & suffix_matches
        end
        hits.uniq
      end

      # "从 A 转 500 到 B" / "from A to B": the names on each side, as written.
      def transfer_accounts(text, amounts)
        return [nil, nil] unless text.match?(/从|從|\bfrom\b/i)
        legs = text.dup
        amounts.reverse_each { |amount| legs[amount.from...amount.to] = " " }
        lowered = legs.downcase
        if (match = lowered.match(/(?:从|從)\s*(.+?)\s*(?:转|轉|划).*?(?:到|至|进|進)\s*([^,，。;；]+)/)) ||
            (match = lowered.match(/\bfrom\s+(?:my\s+)?(.+?)\s+to\s+(?:my\s+)?([^,.;]+)/))
          return [match[1].strip.presence, match[2].sub(TRAILING_TRANSFER_DATE, "").strip.presence]
        end
        [nil, nil]
      end

      def category_hint(lowered)
        CATEGORIES_BY_LENGTH.find { |word, _| Lexicon.word_in?(lowered, word) }&.last
      end

      # The category named after a recategorize verb ("归类为交通", "to Transportation").
      def category_target(lowered)
        marker = RECATEGORIZE_BY_LENGTH.find { |w| Lexicon.word_in?(lowered, w) }
        latin_marker = marker&.match?(/\A[a-z]/)
        tail = if marker && !latin_marker && (index = lowered.index(marker)) then lowered[(index + marker.length)..]
        elsif (match = lowered.match(/\b(?:to|as|into|under)\s+([^,;]+)\z/)) then match[1]
        end
        return nil unless tail
        tail = tail.split(/[，,。；;]|然后|然後|and then|then/).first.to_s.strip
        tail.sub(/\A(为|為|到|成|as|into|under)\s*/, "").sub(/[.!?。！？]+\z/, "").sub(/(类别|類別|类|類|category)\s*\z/i, "").strip.presence
      end

      def page(lowered)
        PAGES_BY_LENGTH.find { |word, _| Lexicon.word_in?(lowered, word) }&.last
      end

      def remainder(text, amounts, account_ids)
        rest = text.dup
        amounts.sort_by(&:from).reverse_each { |a| rest[a.from...a.to] = " " if a.from >= 0 && a.to <= rest.length }
        rest = rest.downcase
        names = @accounts.select { |a| account_ids.include?(a[:id]) }.flat_map { |a| a[:raw_names] }.compact
        (names + @aliases.keys).sort_by { |n| -n.length }.each { |name| rest = rest.gsub(name.downcase, " ") }
        REMAINDER_NOISE.each { |pattern| rest.gsub!(pattern, " ") }
        rest.gsub(/[，,。.!！?？:：;；$¥￥€£()（）]/, " ").gsub(/\s+/, " ").strip
      end

      # Several items in one sentence ("早餐8刀，午饭15刀，打车22刀"): split on list separators.
      def segments(text) = text.split(/[，,；;、]|\band\b|以及|还有|還有/).map(&:strip).reject(&:empty?)

      def quoted_spans(text)
        Lexicon::QUOTES.flat_map do |open, close|
          spans = []
          index = 0
          while (start = text.index(open, index)) && (finish = text.index(close, start + 1))
            spans << (start..finish)
            index = finish + 1
          end
          spans
        end
      end

      def normalize(value) = value.to_s.unicode_normalize(:nfkc).downcase.gsub(/[^\p{L}\p{N}]+/, "")
    end
  end
end
