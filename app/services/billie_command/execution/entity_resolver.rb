module BillieCommand
  module Execution
    # Resolves references in a plan to the signed-in person's own records. Every lookup is scoped to
    # @user; an id or name belonging to anyone else resolves to nothing (indistinguishable from "does
    # not exist"). Ambiguity is reported, never guessed: two accounts matching "Chase" → a choice.
    class EntityResolver
      Resolution = Data.define(:status, :value, :options, :note) do
        def self.found(value, note: nil) = new(status: :found, value: value, options: [], note: note)
        def self.missing(options = []) = new(status: :missing, value: nil, options: options, note: nil)
        def self.ambiguous(options) = new(status: :ambiguous, value: nil, options: options, note: nil)
        def found? = status == :found
      end

      # Words that only describe the kind of account ("信用卡", "card") and are not part of its name.
      ACCOUNT_NOISE = /信用卡|储蓄卡|借记卡|银行卡|账户|帐户|卡|credit\s*card|debit\s*card|checking|savings|account|card|\bthe\b|\bmy\b|我的|用/i

      def initialize(user, context)
        @user = user
        @context = context
      end

      # Which accounts may take part in a command, by purpose, in the order they are offered.
      # Loans (mortgage, auto, personal), investment and receivable accounts never pay for a purchase or
      # receive income; credit cards never receive income. Transfers may pay a card or a loan.
      PURPOSES = {
        any: nil,
        spending: %w[credit_card checking cash payment_app savings other],
        income: %w[checking savings cash payment_app investment other],
        transfer_from: %w[checking savings cash payment_app investment credit_card other],
        transfer_to: %w[checking savings cash payment_app investment credit_card loan other]
      }.freeze

      def all_accounts
        @all_accounts ||= @user.finance_bank_accounts.ordered.reject(&:archived?)
      end

      # Eligible accounts for a purpose, most suitable first (then the person's own sort order).
      def accounts(purpose = :any)
        types = PURPOSES.fetch(purpose)
        return all_accounts unless types
        all_accounts.select { |a| types.include?(a.account_type) }.sort_by.with_index { |a, i| [types.index(a.account_type), i] }
      end

      def eligible?(account, purpose) = accounts(purpose).include?(account)

      def account_option(account)
        {value: account.id.to_s, label: account.display_name.to_s, currency: account.currency, type: account.account_type}
      end

      def account_options(purpose = :any, currency: nil)
        list = accounts(purpose)
        list = list.select { |a| a.currency == currency } if currency
        list.map { |a| account_option(a) }
      end

      # reference: opaque ref ("acct_2"), an own account id (clarification answers), or a name/alias.
      # An account that exists but does not fit the purpose resolves to :incompatible (never used silently).
      def account(reference, currency: nil, purpose: :any)
        eligible = accounts(purpose)
        options = -> { eligible.map { |a| account_option(a) } }
        return Resolution.missing(options.call) if reference.blank?
        text = reference.to_s.strip
        found = if (by_ref = @context.account_for_ref(text))
          [by_ref]
        elsif text.match?(/\A\d{1,18}\z/)
          all_accounts.select { |a| a.id.to_s == text }
        else
          match_accounts(text, all_accounts)
        end
        fitting = found.select { |a| eligible.include?(a) }
        return Resolution.new(status: :incompatible, value: nil, options: options.call, note: nil) if found.any? && fitting.empty?
        fitting = fitting.select { |a| a.currency == currency } if currency && fitting.many? && fitting.any? { |a| a.currency == currency }
        return Resolution.found(fitting.first) if fitting.one?
        return Resolution.ambiguous(fitting.map { |a| account_option(a) }) if fitting.many?
        Resolution.missing(options.call)
      end

      # The single eligible account for a purpose, used only when there is exactly one (shown in the preview).
      def only_account(purpose = :any)
        list = accounts(purpose)
        list.one? ? list.first : nil
      end

      # Exact (case-insensitive) name, localized label of a default category, or a category the
      # categorizer derives from the hint. Returns nil when nothing safe matches.
      def category(hint, allow_categorizer: false, amount: nil)
        result = category_resolution(hint)
        return result.value if result.found?
        if allow_categorizer && hint.present? && result.status == :missing
          guess = categorizer.categorize(hint.to_s.strip, -(amount || 1).to_d)
          return guess if guess.present? && guess != Finance::Transaction::UNCATEGORIZED && @context.categories.include?(guess)
        end
        nil
      end

      def category_resolution(hint)
        return Resolution.missing if hint.blank?
        literal = hint.to_s.strip
        names = @context.categories
        return Resolution.found(literal) if names.include?(literal)
        text = literal.unicode_normalize(:nfkc)
        matches = names.select { |name| name.unicode_normalize(:nfkc).casecmp?(text) }
        if matches.empty?
          matches = names.select { |name| Finance::DefaultCategories.names_in_all_locales(name).any? { |label| label.casecmp?(text) } }
        end
        # "Food and dining" for "Food & dining"; "grocery" for "Groceries".
        matches = names.select { |name| category_labels(name).any? { |label| category_key(label) == category_key(text) } } if matches.empty?
        # A prefix of four letters, or of two Chinese characters ("材料" for 材料费 and 材料运费).
        if matches.empty? && (text.length >= 4 || (text.length >= 2 && text.match?(/\A\p{Han}+\z/)))
          matches = names.select { |name| name.downcase.start_with?(text.downcase) }
        end
        # A path through the hierarchy ("Food & dining > Restaurants", "餐饮/外卖") names its last level.
        if matches.empty? && (segments = text.split(/\s*[>›»\/／|｜]\s*/).reject(&:empty?)).many?
          return category_resolution(segments.last)
        end
        if matches.empty? && text.length >= 6 && text.match?(/\A[a-z ]+\z/i)
          matches = names.select { |name| category_labels(name).any? { |label| one_edit?(label.downcase, text.downcase) } }
        end
        return Resolution.found(matches.first) if matches.one?
        return Resolution.missing if matches.empty?
        Resolution.ambiguous(matches.map { |name| {value: name, label: Finance::DefaultCategories.label(name)} })
      end

      def category_labels(name) = Finance::DefaultCategories.names_in_all_locales(name).map { |label| label.unicode_normalize(:nfkc) }

      def category_key(text)
        text.downcase.gsub("&", " and ").split(/[^\p{L}\p{N}]+/).reject(&:empty?)
          .map { |word| word.sub(/ies\z/, "y").sub(/(?<=[a-z])(?<!s)s\z/, "") }.join(" ")
      end

      def category_options(hint = nil)
        if hint.present?
          result = category_resolution(hint)
          return result.options if result.status == :ambiguous
        end
        @context.categories.map { |name| {value: name, label: Finance::DefaultCategories.label(name)} }
      end

      # The categorizer used for imports (merchant rules, learned knowledge, defaults).
      def suggested_category(description, amount)
        guess = categorizer.categorize(description.to_s, amount)
        guess.presence || Finance::Transaction::UNCATEGORIZED
      rescue
        Finance::Transaction::UNCATEGORIZED
      end

      # Live transactions matching a merchant/description text, inside a date or period.
      def transactions(query:, from: nil, to: nil, amount: nil, limit: 50)
        scope = Finance::Transaction.live.where(user_id: @user.id)
        scope = scope.where(booked_on: from..) if from
        scope = scope.where(booked_on: ..to) if to
        scope = scope.where("ABS(finance_transactions.amount) = ?", amount) if amount
        return scope.order(booked_on: :desc, id: :desc).limit(limit) if query.blank?
        scope = scope.left_joins(:merchant)
        found = text_match(scope, query.to_s.strip)
        words = query.to_s.split(/[[:space:]]+/).map(&:strip).reject { |word| word.length < 2 }.uniq
        if words.many? && !found.exists?
          # "uber trip" for "UBER *TRIP": every word must match. A word that matches none of the person's
          # transactions at all ("order", "purchase") says nothing about which one is meant.
          # Only a generic word may be ignored: "starbucks refund" must not resolve to a Starbucks purchase.
          known = words.select { |word| text_match(Finance::Transaction.live.where(user_id: @user.id).left_joins(:merchant), word).exists? }
          ignorable = (words - known).all? { |word| GENERIC_TRANSACTION_WORDS.include?(word.downcase) }
          found = known.reduce(scope) { |acc, word| text_match(acc, word) } if known.any? && ignorable
        end
        found.order(booked_on: :desc, id: :desc).limit(limit)
      end

      GENERIC_TRANSACTION_WORDS = %w[order orders purchase purchases payment payments charge charges transaction transactions expense expenses
        spending bill bills entry record the my a an of for to at on in 的 那笔 这笔 一笔 消费 支出].freeze

      def text_match(scope, text)
        like = "%#{ActiveRecord::Base.sanitize_sql_like(text)}%"
        scope.where("finance_transactions.description ILIKE :q OR finance_transactions.original_description ILIKE :q OR finance_merchants.name ILIKE :q", q: like)
      end
      private :text_match

      def transaction_option(entry)
        {value: entry.id.to_s, label: "#{entry.booked_on.iso8601} · #{entry.description.to_s.first(60)} · #{Values.money(entry.amount.abs)} #{entry.denominated_currency}"}
      end

      # Institution names and aliases from the canonical registry, grouped per institution, so "招行",
      # "CMB" and "招商银行" find an account whose bank is stored under any one of them.
      def self.institution_groups
        @institution_groups ||= Finance::InstitutionDomain.all.each_with_object({}) do |institution, index|
          names = [*institution["display_name"].to_h.values, *institution["aliases"], institution["legal_name"]]
            .compact.map { |name| name.to_s.unicode_normalize(:nfkc).strip }.reject { |name| name.length < 2 }.uniq
          names.each { |name| (index[name.downcase.gsub(/[^\p{L}\p{N}]+/, "")] ||= []) << names.freeze }
        end.freeze
      end

      private

      def categorizer
        @categorizer ||= Finance::Categorizer.new(user: @user)
      end

      ACCOUNT_ENDING_PREFIX = /(?:尾[号码號碼]|(?<![a-z])ending(?:\s+in)?|(?<![a-z])last\s+(?:4|four)(?:\s+digits)?|•{2,}|x{2,})(?:\s*[:：])?/i
      ACCOUNT_ENDING = /#{ACCOUNT_ENDING_PREFIX}\s*(\d{4})(?!\d)/

      # Record lookup accepts more ways of writing a card suffix than the sentence extractor
      # (which shares ACCOUNT_ENDING above and must not read "x"/"*" before an amount as a suffix).
      RECORD_ENDING_PREFIX = /(?:尾[号码號碼数數]|(?:卡号|卡號)?(?:末|后|後)(?:四|4)[位码碼]|(?<![a-z])ending(?:\s+in)?|(?<![a-z])last\s+(?:4|four)(?:\s+digits)?|•+|·{2,}|\.{2,}|…|\*+|(?<![a-z])x+)(?:\s*[:：])?/i
      RECORD_ENDING = /#{RECORD_ENDING_PREFIX}\s*(\d{4})(?!\d)|(?<!\d)(\d{4})\s*(?:结尾|結尾)/i
      BARE_DIGITS = /(?<![\d.])\d{4}(?![\d.])/

      # Words that state an account's type. A stated type narrows a set of matching accounts and never
      # widens it; an account whose own name contains the word still counts as that type.
      ACCOUNT_TYPE_WORDS = [
        [/信用卡|credit\s*cards?|(?<![a-z])cc(?![a-z])/i, %w[credit_card]],
        [/储蓄卡|儲蓄卡|借记卡|借記卡|debit\s*cards?/i, %w[checking savings]],
        [/储蓄账户|儲蓄帳戶|储蓄帐户|(?<![a-z])savings(?:\s+accounts?)?(?![a-z])/i, %w[savings]],
        [/支票账户|支票帳戶|(?<![a-z])checking(?:\s+accounts?)?(?![a-z])/i, %w[checking]],
        [/房贷|房貸|车贷|車貸|贷款|貸款|(?<![a-z])(?:mortgages?|loans?)(?![a-z])/i, %w[loan]],
        [/证券|證券|股票账户|股票帳戶|投资账户|投資帳戶|(?<![a-z])brokerage(?:\s+accounts?)?(?![a-z])|(?<![a-z])investment\s+accounts?(?![a-z])/i, %w[investment]]
      ].freeze

      # Currency names, codes and symbols that may qualify an account mention ("Wise EUR", "招行美元户").
      ACCOUNT_CURRENCY_WORDS = [
        [/港币|港幣|港元|(?<![a-z])hkd(?![a-z])|hk\$/i, "HKD"], [/新台币|新台幣|台币|台幣|(?<![a-z])twd(?![a-z])|nt\$/i, "TWD"],
        [/澳元|澳币|澳幣|(?<![a-z])aud(?![a-z])|a\$/i, "AUD"], [/加元|加币|加幣|(?<![a-z])cad(?![a-z])|c\$/i, "CAD"],
        [/新加坡元|新币|新幣|(?<![a-z])sgd(?![a-z])|s\$/i, "SGD"],
        [/美元|美金|(?<![a-z])usd(?![a-z])|us\$|(?<![a-z])dollars?(?![a-z])/i, "USD"], [/欧元|歐元|(?<![a-z])eur(?:os?)?(?![a-z])|€/i, "EUR"],
        [/英镑|英鎊|(?<![a-z])gbp(?![a-z])|(?<![a-z])pounds?(?![a-z])|£/i, "GBP"], [/人民币|人民幣|(?<![a-z])(?:rmb|cny)(?![a-z])/i, "CNY"],
        [/日元|日圓|日币|日幣|(?<![a-z])(?:jpy|yen)(?![a-z])/i, "JPY"], [/韩元|韓元|(?<![a-z])krw(?![a-z])|₩/i, "KRW"],
        [/瑞士法郎|(?<![a-z])chf(?![a-z])/i, "CHF"]
      ].freeze
      RECORD_NOISE = /户口|戶口|账号|帳號|卡号|卡號|户|戶/

      def match_accounts(text, directory)
        text = text.unicode_normalize(:nfkc)
        tail, text = record_ending(text, directory)
        return [] if tail == :conflict
        pool = tail ? directory.select { |a| a.last4.to_s == tail } : directory
        types = ACCOUNT_TYPE_WORDS.filter_map { |pattern, list| list if pattern.match?(text) }.flatten.uniq
        currency = ACCOUNT_CURRENCY_WORDS.find { |pattern, _| pattern.match?(text) }&.last
        if bare_mention?(text)
          return [] unless tail || types.any? || currency
          # "my brokerage" names Fidelity Brokerage before it names every investment account.
          return narrow(named_matches(text, pool).presence || pool, types, currency, text)
        end
        named = named_matches(text, pool)
        if named.empty?
          # Read the stated type and currency as qualifiers, then match what is left as a name.
          rest = ACCOUNT_TYPE_WORDS.reduce(text) { |acc, (pattern, _)| acc.gsub(pattern, " ") }
          rest = ACCOUNT_CURRENCY_WORDS.reduce(rest) { |acc, (pattern, _)| acc.gsub(pattern, " ") }
          named = named_matches(rest, pool) if rest != text
        end
        named = typo_matches(text, pool) if named.empty?
        narrow(named, types, currency, text)
      end

      # [last4, remaining text]; [:conflict, text] when two different suffixes are given.
      def record_ending(text, directory)
        if (match = RECORD_ENDING.match(text))
          rest = text.sub(match[0], " ")
          return [:conflict, rest] if RECORD_ENDING.match?(rest)
          return [match[1] || match[2], rest]
        end
        digits = text.scan(BARE_DIGITS)
        # A lone four-digit number that is one of the person's card suffixes and not part of a name.
        if digits.one? && directory.any? { |a| a.last4.to_s == digits.first } &&
            directory.none? { |a| [a.display_name, a.name].any? { |name| name.to_s.include?(digits.first) } }
          return [digits.first, text.sub(BARE_DIGITS, " ")]
        end
        [nil, text]
      end

      def bare_mention?(text)
        rest = ACCOUNT_TYPE_WORDS.reduce(text) { |acc, (pattern, _)| acc.gsub(pattern, " ") }
        rest = ACCOUNT_CURRENCY_WORDS.reduce(rest) { |acc, (pattern, _)| acc.gsub(pattern, " ") }
        normalize(rest.gsub(ACCOUNT_NOISE, " ").gsub(RECORD_NOISE, " ").delete("的")).empty?
      end

      def narrow(accounts, types, currency, text)
        if types.any?
          accounts = accounts.select do |a|
            types.include?(a.account_type) || ACCOUNT_TYPE_WORDS.any? { |pattern, _| pattern.match?(text) && pattern.match?(a.display_name.to_s + " " + a.name.to_s) }
          end
        end
        accounts = accounts.select { |a| a.currency == currency } if currency
        accounts
      end

      # Exact name first, then containment, over the text as written, with immediate repetitions collapsed
      # ("招商银行银行", "chase chase") and with any registry name of an account's institution swapped in.
      def named_matches(text, pool)
        variants = [text, collapse_repeats(text)].uniq
        variants += variants.flat_map { |variant| institution_variants(variant, pool) }
        variants.uniq!
        exact = pool.select { |a| variants.any? { |variant| exact_name?(variant, a) } }
        return exact if exact.any?
        pool.select { |a| variants.any? { |variant| contains_name?(variant, a) } }
      end

      def exact_name?(text, account)
        names = [account.display_name, account.custom_name].map { |name| normalize(name) }.reject(&:empty?)
        names.include?(normalize(text)) || names.include?(strip_noise(text))
      end

      def contains_name?(text, account)
        stripped = strip_noise(text)
        return false if stripped.length < 2
        haystacks = [account.display_name, account.custom_name, account.name, account.bank_name].compact.map { |value| normalize(value) }.reject(&:empty?)
        return true if haystacks.any? { |hay| hay.include?(stripped) }
        # Several words, each naming part of the same account ("台新 Richart").
        words = text.gsub(ACCOUNT_NOISE, " ").gsub(RECORD_NOISE, " ").split(/\s+/).map { |word| normalize(word) }.reject { |word| word.length < 2 }
        words.many? && words.all? { |word| haystacks.any? { |hay| hay.include?(word) } }
      end

      def strip_noise(text) = normalize(text.gsub(ACCOUNT_NOISE, " ").gsub(RECORD_NOISE, " ").strip.delete_suffix("的"))

      def collapse_repeats(text)
        text.gsub(/(\p{Han}{2,}?)\1+/, '\1').gsub(/(?<![\p{L}\p{N}])([\p{L}\p{N}]+)(?:\s+\1(?![\p{L}\p{N}]))+/i, '\1')
      end

      def institution_variants(text, pool)
        lowered = text.downcase
        groups = pool.flat_map do |a|
          [a.bank_name, a.name].flat_map { |name| self.class.institution_groups.fetch(normalize(name), []) }
        end.uniq
        groups.flat_map do |names|
          names.flat_map do |name|
            pattern = name.match?(/\A[\x20-\x7e]{1,5}\z/) ? /(?<![a-z0-9])#{Regexp.escape(name.downcase)}(?![a-z0-9])/ : Regexp.new(Regexp.escape(name.downcase))
            next [] unless pattern.match?(lowered)
            (names - [name]).map { |other| lowered.sub(pattern, " #{other} ") }
          end
        end
      end

      # Last resort: every word of five or more letters is one edit away from a word of one account's names.
      def typo_matches(text, pool)
        words = text.downcase.gsub(ACCOUNT_NOISE, " ").scan(/[a-z]+/)
        return [] if words.empty? || words.none? { |word| word.length >= 5 }
        # Digits or non-Latin words in the mention are never checked here, so they must not be silently ignored.
        return [] if text.downcase.gsub(ACCOUNT_NOISE, " ").gsub(/[a-z]+/, " ").match?(/[\p{L}\p{N}]/)
        pool.select do |a|
          vocabulary = [a.display_name, a.custom_name, a.name, a.bank_name].compact.flat_map { |value| value.downcase.scan(/[a-z]+/) }
          words.all? { |word| vocabulary.include?(word) || (word.length >= 5 && vocabulary.any? { |known| one_edit?(word, known) }) }
        end
      end

      def one_edit?(a, b)
        return false if (a.length - b.length).abs > 1 || a == b
        a, b = b, a if a.length > b.length
        i = 0
        i += 1 while i < a.length && a[i] == b[i]
        return a[i + 1..] == b[i + 1..] if a.length == b.length
        a[i..] == b[i + 1..]
      end

      def normalize(value) = value.to_s.unicode_normalize(:nfkc).downcase.gsub(/[^\p{L}\p{N}]+/, "")
    end
  end
end
