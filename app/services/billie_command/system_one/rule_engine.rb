module BillieCommand
  module SystemOne
    # Evaluates validated rule definitions against extracted features. Deterministic and bounded: every check
    # is a set membership or a literal substring test. Returns the winning match, or nil when no rule matches or
    # the best rules disagree (equal priority, different intents) — then the router uses another layer.
    class RuleEngine
      Match = Data.define(:rule_key, :version, :intent, :parameters, :priority, :residual)
      QUERY_TEXT_NOISE = %w[查找 找一下 找出 找 交易记录 交易 记录 的 show me find search transactions transaction all my 超过 以上 over above more than 元 块 刀 美元].freeze
      QUERY_NOISE_PATTERNS = QUERY_TEXT_NOISE.sort_by { |word| -word.length }.map do |word|
        /(?<![a-z])#{Regexp.escape(word)}(?![a-z])/i
      end.freeze
      COMPARE = %w[比较 比較 对比 對比 每月 每个月 按月 compare comparison monthly by\ month month\ by\ month].freeze
      MIN_AMOUNT = %w[超过 超過 以上 大于 大於 over above more\ than greater\ than at\ least >].freeze

      # rules: [{definition:, version:}] (frozen definitions from RuleDefinition.validate!)
      def initialize(rules, today:, locale: nil)
        @rules = rules
        @today = today
        @locale = locale
      end

      def match(features)
        slots = Slots.new(features, today: @today)
        candidates = @rules.filter_map do |rule|
          definition = rule[:definition]
          next unless applies?(definition, features, slots)
          parameters = emit(definition["emit"], slots)
          Match.new(rule_key: definition["rule_key"], version: rule[:version], intent: definition["intent"], parameters: parameters,
            priority: definition["priority"], residual: slots.residual(definition))
        end
        return nil if candidates.empty?
        best = candidates.max_by(&:priority)
        rivals = candidates.select { |c| c.priority == best.priority && c.intent != best.intent }
        rivals.empty? ? best : nil
      end

      # All matching rules (for evaluation and shadow comparison).
      def matches(features)
        slots = Slots.new(features, today: @today)
        @rules.select { |rule| applies?(rule[:definition], features, slots) }
      end

      private

      def applies?(definition, features, slots)
        return false unless definition["locales"].include?("*") || @locale.nil? || definition["locales"].include?(@locale)
        return false unless definition["require"].all? { |feature| slots.feature?(feature) }
        return false if definition["forbid"].any? { |feature| slots.feature?(feature) }
        return false if definition["any_verbs"].any? && definition["any_verbs"].none? { |verb| features.verb?(verb.to_sym) }
        return false if definition["none_verbs"].any? { |verb| features.verb?(verb.to_sym) }
        return false if definition["any_keywords"].any? && definition["any_keywords"].none? { |word| Lexicon.word_in?(features.lowered, word) }
        return false if definition["none_keywords"].any? { |word| Lexicon.word_in?(features.lowered, word) }
        max = definition["max_remainder"]
        return false if max && slots.residual(definition).length > max
        true
      end

      def emit(spec, slots)
        spec.each_with_object({}) do |(param, source), out|
          value = if source.start_with?("=") then source[1..]
          else source.scan(/\$([a-z_]+)/).flatten.lazy.map { |slot| slots.value(slot) }.find(&:present?)
          end
          out[param] = value if value.present?
        end
      end

      # Slot values derived from features (all strings, or arrays of string maps for items).
      class Slots
        def initialize(features, today:)
          @f = features
          @today = today
        end

        def feature?(name)
          case name
          when "amount" then @f.amounts.any?
          when "single_amount" then @f.amounts.one?
          when "multiple_amounts" then @f.amounts.size >= 2 && items.size == @f.amounts.size
          when "no_amount" then @f.amounts.empty?
          when "date" then @f.date.present?
          when "period" then @f.period.present?
          when "horizon" then @f.horizon_days.present?
          when "page" then @f.page.present?
          when "category_target" then @f.category_target.present?
          when "category_hint" then @f.category_hint.present?
          when "account" then @f.accounts.any?
          when "transfer_accounts" then @f.from_account.present? && @f.to_account.present?
          when "negation" then @f.negation
          when "question" then @f.question
          when "hypothetical" then @f.hypothetical
          when "correction" then @f.correction
          when "quoted_only" then @f.quoted_only
          when "query_text" then value("query_text").present?
          when "recat_query" then value("recat_query").present?
          else false
          end
        end

        def value(name)
          case name
          when "amount" then @f.amount && Values.money(@f.amount.value)
          when "currency" then @f.amount&.currency
          when "date" then @f.date
          when "period" then period
          when "horizon" then @f.horizon_days&.clamp(7, 365)&.to_s
          when "page" then @f.page
          when "merchant" then merchant
          when "description" then @f.remainder.presence&.first(80)
          when "category_hint" then @f.category_hint
          when "category_target" then Lexicon::CATEGORY_WORDS.fetch(@f.category_target.to_s.downcase, @f.category_target)
          when "account" then (@f.accounts.one? ? @f.accounts.first.to_s : nil)
          when "from_account" then @f.from_account
          when "to_account" then @f.to_account
          when "items" then items.presence
          when "query_text" then query_text
          when "recat_query" then recat_query
          when "recat_period" then @f.date || period
          when "min_amount" then (Lexicon.includes_word?(@f.lowered, MIN_AMOUNT) && @f.amount) ? Values.money(@f.amount.value) : nil
          when "group_by" then Lexicon.includes_word?(@f.lowered, COMPARE) ? "month" : nil
          end
        end

        # What the rule did not account for: the leftover text without verbs, pages, question words and the
        # rule's own keywords. A long residual means the command says more than the rule understands.
        def residual(definition)
          rest = @f.remainder.downcase
          words = definition["any_keywords"] + Lexicon::QUERY_WORDS + Lexicon::NAVIGATION_VERBS + Lexicon::EXPENSE_VERBS + Lexicon::INCOME_VERBS +
            Lexicon::TRANSFER_VERBS + Lexicon::RECATEGORIZE_VERBS + Lexicon::PAGES.keys + %w[吗 嗎 呢 ? 管理 页面 頁面 page 一下 我 现在 現在 是 有 了 的 to my me what's what is]
          words.sort_by { |w| -w.length }.each do |word|
            rest = if word.match?(/\A[\x20-\x7e]+\z/) && word.match?(/[a-z]/)
              rest.gsub(/(?<![a-z])#{Regexp.escape(word)}(?![a-z])/i, " ")
            else
              rest.gsub(word, " ")
            end
          end
          rest.gsub(/\s+/, " ").strip
        end

        private

        def period
          value = @f.period
          return nil unless value
          return value unless value.start_with?("days:")
          days = value.split(":").last.to_i.clamp(1, 3650)
          "#{(@today - (days - 1)).iso8601}..#{@today.iso8601}"
        end

        def merchant
          text = @f.remainder.to_s
          return nil if text.empty?
          alias_hit = Lexicon::MERCHANT_ALIASES.find { |word, _| text.downcase.include?(word.downcase) }&.last
          return alias_hit if alias_hit
          return nil if Lexicon::CATEGORY_WORDS.key?(text.downcase)
          words = text.split(/\s+/)
          return nil if words.size > 4 || text.length > 40
          text.split(/\s+/).map { |w| w.match?(/\A[a-z]/) ? w.capitalize : w }.join(" ")
        end

        def items
          @items ||= @f.segments.filter_map do |segment|
            sub = Extractor.new.call(segment)
            next unless sub.amounts.one?
            {"amount" => Values.money(sub.amount.value), "currency" => sub.amount.currency, "description" => sub.remainder.presence&.first(80),
             "category_hint" => sub.category_hint, "date" => sub.date || @f.date}.compact
          end
        end

        def query_text
          rest = @f.remainder.downcase
          QUERY_NOISE_PATTERNS.each { |pattern| rest = rest.gsub(pattern, " ") }
          rest = rest.gsub(/\s+/, " ").strip
          rest.length.between?(2, 40) ? rest : nil
        end

        def recat_query
          text = @f.lowered
          zh = text.match(/(?:把|将|將)\s*(.+?)\s*(?:归类|歸類|分类|分類|改成|改为|改為|标记|標記|归到|歸到|归为|歸為)/)
          en = text.match(/(?:move|recategorize|categorize|mark)\s+(.+?)\s+(?:to|as|into|under)\s+/)
          raw = (zh || en)&.captures&.first
          return nil unless raw
          raw = raw.gsub(/(今天|昨天|前天|上周|本月|上个月|这个月)的?|(today's|yesterday's|today|yesterday|last week's|this month's)/, " ")
            .gsub(/\b(the|my|transactions?|purchases?|payments?|charges?)\b/, " ").gsub(/的|那笔|那筆|那些|交易|消费|记录/, " ")
          raw = raw.gsub(/\s+/, " ").strip
          raw.length.between?(2, 40) ? raw : nil
        end
      end
    end
  end
end
