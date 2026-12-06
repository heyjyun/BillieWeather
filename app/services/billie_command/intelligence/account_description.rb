require "bigdecimal"

module BillieCommand
  module Intelligence
    # System 0/1 extraction of accounts described in a sentence: the Ruby port of
    # packages/billie-commands/src/intelligence/accountDescription.ts (keep them in step; both run
    # packages/billie-commands/fixtures/nl-intelligence-cases.json). Deterministic, bounded, no model.
    #
    # Shared credit: several cards on ONE credit line become one credit_facility (the only liability) and one
    # payment_instrument per card. Utilized credit is derived and never treated as the amount owed; the amount
    # owed stays unknown unless stated. Nothing the person did not say is invented.
    class AccountDescription
      Institution = Data.define(:id, :en, :zh, :currency, :pattern, :hint)

      # Every localized name and alias, longest first; short ASCII names (<= 5 chars, e.g. "CMB") only as whole words.
      # The TypeScript extractor (institutionPattern) builds the same pattern from the same file.
      def self.institution_pattern(names)
        unique = names.compact.map(&:to_s).reject { |n| n.strip.empty? }.uniq.sort_by { |n| [-n.length, n] }
        # ASCII-only word boundaries, as JavaScript's \b: "一张CMB信用卡" names CMB (Ruby's \b would treat 张 as a word letter).
        Regexp.new(unique.map { |n| n.match?(/\A[\x20-\x7e]{1,5}\z/) ? "(?<![A-Za-z0-9_])#{Regexp.escape(n)}(?![A-Za-z0-9_])" : Regexp.escape(n) }.join("|"), Regexp::IGNORECASE)
      end

      # The ONE canonical institution registry (packages/finance-core/schema/institutions.json, owned by Accounts &
      # Assets, also read by Finance::InstitutionDomain and the TypeScript extractor). No separate vocabulary here.
      INSTITUTIONS = JSON.parse(Rails.root.join("packages/finance-core/schema/institutions.json").read)["institutions"].map do |i|
        names = i["display_name"].to_h
        # Empty localized names ("zh-CN": "" for Venmo) fall back like missing ones.
        Institution.new(i["id"], names["en"].presence || i["id"], names["zh-CN"].presence || names["zh-TW"].presence || names["en"].presence || i["id"], i["recommended_currency"],
          institution_pattern(names.values + Array(i["aliases"])), i["default_account_type_hint"])
      end.freeze

      TYPE_WORDS = [
        [/电子钱包|電子錢包|钱包|錢包|ウォレット|지갑|billetera|\b(?:digital\s+|e-)?wallets?\b/i, "payment_app"],
        [/信用卡|credit\s*cards?/i, "credit_card"],
        [/储蓄卡|儲蓄卡|储蓄账户|儲蓄帳戶|储蓄帐户|定期存款|活期账户|存折|savings\s+accounts?|savings/i, "savings"],
        [/借记卡|借記卡|支票账户|checking\s+accounts?|checking|debit\s*cards?/i, "checking"],
        [/房贷|房貸|车贷|車貸|贷款|貸款|mortgage|\bloans?\b/i, "loan"],
        [/证券账户|股票账户|投资账户|brokerage(?:\s+account)?|investment\s+account/i, "investment"]
      ].freeze

      CURRENCY_WORDS = [
        [/人民币|人民幣|rmb|cny|yuan/i, "CNY"], [/美元|美金|usd|us\s*dollar|dollar/i, "USD"], [/港币|港幣|港元|hkd/i, "HKD"],
        [/€|欧元|歐元|eur|euro/i, "EUR"], [/£|英镑|英鎊|gbp|pound/i, "GBP"], [/日元|日圓|jpy|yen/i, "JPY"], [/新台币|台币|twd/i, "TWD"]
      ].freeze
      CURRENCY_BEFORE = /(人民币|人民幣|rmb|cny|美元|美金|usd|us\s*dollar|港币|港幣|港元|hkd|欧元|歐元|eur|英镑|英鎊|gbp|日元|日圓|jpy|新台币|台币|twd)\s*\z/i
      INTRODUCES = /(?:[一两二三四五六七八九几兩幾\d]\s*[个張张個只枚份]|有|还有|還有|以及|\b(?:a|an|one|two|three|another|my|also)\b)\s*(?:[\p{L}\s]{0,8})\z/i

      LABELS = [
        [/(?:可用额度|可用額度|可用信用|剩余额度|available\s+credit|available\s+limit|available)\s*(?:是|为|為|有|还有|:|：|of|is|=)?\s*\z/i, "available_credit"],
        [/(?:总额度|總額度|信用额度|信用額度|授信额度|额度|額度|credit\s+limit|total\s+limit|credit\s+line|limit)\s*(?:是|为|為|有|:|：|of|is|=)?\s*\z/i, "credit_limit"],
        [/(?:欠款|欠了|欠|待还|應還|应还|账单金额|owe|owed|outstanding(?:\s+balance)?|statement\s+balance)\s*(?:是|为|為|有|:|：|of|is|=)?\s*\z/i, "outstanding_balance"],
        [/(?:余额|餘額|结余|存款|里面有|裡面有|balance|has|with)\s*(?:是|为|為|有|:|：|of|is|=)?\s*\z/i, "balance"]
      ].freeze

      SHARED = /共享|共用|同一个账户|同一個帳戶|同一个额度|一个额度|shared?\s+(?:one\s+|a\s+|the\s+same\s+)?(?:credit\s+)?(?:line|limit|account)|share\s+(?:one|a|the\s+same)/i
      INSTALLMENTS = /分期|installments?|instalments?|\bemi\b/i
      SETTLEMENT = /(?:自动|自動)?(?:结算|結算|还款|購匯|购汇|转换|轉換)(?:成|为|為|到)?\s*(人民币|人民幣|rmb|cny)|settle[sd]?\s+(?:in|into|as)\s+(cny|rmb|yuan)|auto-?\s*convert(?:ed|s)?\s+(?:to|into)\s+(cny|rmb|yuan)/i
      PARTIAL = /有些|有的|部分|一部分|some\b|partly|partially|part\s+of/i
      OWED_UNKNOWN = /(?:欠款|欠多少|owe|owed|outstanding)[^。.!?？！]{0,14}(?:不知道|不清楚|不确定|不確定|说不清|說不清|unknown|not\s+sure|don'?t\s+know)|(?:不知道|不清楚|not\s+sure|don'?t\s+know)[^。.!?？！]{0,10}(?:欠|owe)/i
      NUMBER = /(?<![\d.])(\d+(?:\.\d{1,2})?)(?:\s*(万|萬|k|K))?(?![\d.]*\d)/
      DEFAULT_TYPE_NAMES = {"savings" => "Savings", "checking" => "Checking", "credit_card" => "Credit card", "loan" => "Loan", "investment" => "Investment", "cash" => "Cash", "payment_app" => "Wallet"}.freeze
      UNKNOWN_FACTS = %w[installment_principal interest_rate repayment_schedule statement_balance card_number].freeze

      Mention = Data.define(:type, :at, :finish, :currency, :institution, :type_state)

      # A generic account word right after an institution ("招商银行银行", "招行卡", "a Wise account"): an account at
      # that institution whose type is the institution's own (Alipay -> wallet) or unknown for the person to choose.
      GENERIC_WORDS = /银行卡|銀行卡|银行|銀行|账户|帳戶|帐户|账号|帳號|户头|戶頭|卡|(?<![a-z])accounts?(?![a-z])/i
      # After an institution named on its own ("我有一个支付宝，余额300").
      INSTITUTION_ALONE_AFTER = /\A\s*(?:[，,。.;；!！]|\z|余额|餘額|里面|裡面|(?:with|has|balance)(?![a-z]))/i
      Labeled = Data.define(:label, :minor, :at, :currency)

      # Currencies written next to an amount: symbols, ISO codes and names (prefix "HK$2000", suffix "5万港币").
      # The TypeScript mirror (accountDescription.ts) still reads only $, ¥, €, £ and six currency words; it must
      # take the same list when its committed bundle (public/accounts-table.js) can be rebuilt.
      AMOUNT_CURRENCIES = [
        ["HK$", "HKD"], ["NT$", "TWD"], ["C$", "CAD"], ["A$", "AUD"], ["S$", "SGD"], ["US$", "USD"], ["$", "USD"], ["¥", "CNY"], ["￥", "CNY"],
        ["€", "EUR"], ["£", "GBP"], ["₩", "KRW"], ["₹", "INR"],
        ["人民币", "CNY"], ["人民幣", "CNY"], ["rmb", "CNY"], ["cny", "CNY"], ["yuan", "CNY"],
        ["美元", "USD"], ["美金", "USD"], ["usd", "USD"], ["dollars", "USD"], ["dollar", "USD"],
        ["港币", "HKD"], ["港幣", "HKD"], ["港元", "HKD"], ["hkd", "HKD"],
        ["欧元", "EUR"], ["歐元", "EUR"], ["eur", "EUR"], ["euros", "EUR"], ["euro", "EUR"],
        ["英镑", "GBP"], ["英鎊", "GBP"], ["gbp", "GBP"], ["pounds", "GBP"], ["pound", "GBP"],
        ["日元", "JPY"], ["日圓", "JPY"], ["日币", "JPY"], ["日幣", "JPY"], ["jpy", "JPY"], ["yen", "JPY"],
        ["新台币", "TWD"], ["新台幣", "TWD"], ["台币", "TWD"], ["台幣", "TWD"], ["twd", "TWD"],
        ["澳元", "AUD"], ["澳币", "AUD"], ["澳幣", "AUD"], ["aud", "AUD"], ["加元", "CAD"], ["加币", "CAD"], ["加幣", "CAD"], ["cad", "CAD"],
        ["新加坡元", "SGD"], ["新加坡币", "SGD"], ["sgd", "SGD"], ["瑞士法郎", "CHF"], ["chf", "CHF"], ["swiss francs", "CHF"], ["swiss franc", "CHF"],
        ["韩元", "KRW"], ["韓元", "KRW"], ["krw", "KRW"], ["inr", "INR"], ["rupees", "INR"], ["rupee", "INR"],
        ["mxn", "MXN"], ["mexican pesos", "MXN"], ["mexican peso", "MXN"]
      ].sort_by { |word, _| -word.length }.freeze
      AMOUNT_CURRENCY_CODES = AMOUNT_CURRENCIES.to_h { |word, code| [word.downcase, code] }.freeze
      AMOUNT_CURRENCY = AMOUNT_CURRENCIES.map { |word, _| word.match?(/\A[a-z ]+\z/i) ? "(?<![a-z])#{Regexp.escape(word).gsub("\\ ", "\\s+")}(?![a-z])" : Regexp.escape(word) }.join("|")
      AMOUNT_PREFIX = /(#{AMOUNT_CURRENCY})\s*\z/i
      AMOUNT_SUFFIX = /\A\s*(#{AMOUNT_CURRENCY}|元|块|塊)/i

      L = ActionLanguage

      def self.normalize(text)
        out = text.to_s.unicode_normalize(:nfkc).first(2000)
        3.times { out = out.gsub(/(\d)[,，](\d{3})(?!\d)/, '\1\2') }
        out
      end

      def initialize(book_currency:, locale:, today:, type_names: {})
        @book_currency = book_currency
        @locale = locale.to_s
        @today = today.to_s
        @types = DEFAULT_TYPE_NAMES.merge(type_names.to_h.transform_keys(&:to_s))
      end

      # [operations, describes?]
      def call(input)
        text = self.class.normalize(input)
        found = mentions(text)
        return [[], false] if found.empty?
        labeled = amounts(text)
        shared = SHARED.match?(text)
        installments = INSTALLMENTS.match?(text)
        settlement = SETTLEMENT.match?(text)
        partial = settlement && PARTIAL.match?(text)
        owed_unknown = OWED_UNKNOWN.match?(text)
        n = 0
        ref = -> { "op#{n += 1}" }
        ops = []
        nearest = ->(at, pool) { pool.reverse.find { |m| m.at < at } }

        found.reject { |m| m.type == "credit_card" }.each do |mention|
          balance = labeled.find { |a| a.label == "balance" && nearest.call(a.at, found) == mention }
          currency = balance&.currency || mention.currency
          inferred = mention.institution&.currency || @book_currency
          ops << {
            "ref" => ref.call, "operation" => "account.create", "entity" => "account", "selected" => true, "relationships" => [], "depends_on" => [],
            "fields" => {
              "name" => L.field(name_of(mention.institution, mention.type), "inferred"),
              "institution" => mention.institution ? L.field(label_of(mention.institution), "stated") : L.unknown,
              "account_type" => mention.type ? L.field(mention.type, mention.type_state) : L.unknown,
              "currency" => if currency
                              L.field(currency, "stated")
                            else
                              L.field(inferred, "inferred", note: mention.institution&.currency ? "currency_from_institution" : "currency_from_book")
                            end,
              "balance" => balance ? L.field(L.from_minor(balance.minor), "stated") : L.unknown,
              "balance_date" => balance ? L.field(@today, "inferred") : L.unknown
            },
            "unknown" => (mention.type ? [] : ["account_type"]) + (balance ? [] : ["balance"]) + ["last4"]
          }
        end

        credits = found.select { |m| m.type == "credit_card" }
        if credits.any?
          quoted_currency = %w[credit_limit available_credit outstanding_balance].filter_map { |label| labeled.find { |a| a.label == label && a.currency }&.currency }.first
          in_currency = ->(label) { labeled.find { |a| a.label == label && (a.currency.nil? || a.currency == quoted_currency) } }
          limit = in_currency.call("credit_limit")
          available = in_currency.call("available_credit")
          owed = in_currency.call("outstanding_balance")
          currencies = credits.filter_map(&:currency)
          settlement_currency = settlement ? "CNY" : nil
          first_inst = credits.first.institution
          facility_currency = settlement_currency || (currencies.include?(first_inst&.currency.to_s) ? first_inst.currency : currencies.first) || first_inst&.currency || @book_currency
          facility_fields = lambda do |amount_currency|
            {
              "credit_limit" => limit ? L.field(L.from_minor(limit.minor), "stated") : L.unknown,
              "available_credit" => available ? L.field(L.from_minor(available.minor), "stated") : L.unknown,
              "outstanding_balance" => if owed && !owed_unknown
                                         L.field(L.from_minor(owed.minor), "stated")
                                       else
                                         L.unknown(note: owed_unknown ? "owed_unknown_stated" : nil)
                                       end,
              "balance_date" => (available || owed) ? L.field(@today, "inferred") : L.unknown,
              "currency" => L.field(quoted_currency || amount_currency, quoted_currency ? "stated" : "inferred",
                note: settlement_currency ? "currency_settlement" : "currency_from_cards")
            }
          end
          if credits.size == 1 || shared
            facility = L.derive({
              "ref" => ref.call, "operation" => "credit_facility.create", "entity" => "credit_facility", "selected" => true, "relationships" => [], "depends_on" => [],
              "fields" => {
                "name" => L.field(name_of(first_inst, "credit_card"), "inferred"),
                "institution" => first_inst ? L.field(label_of(first_inst), "stated") : L.unknown,
                "account_type" => L.field("credit_card", "stated")
              }.merge(facility_fields.call(facility_currency)).merge(
                "shared" => L.field((shared && credits.size > 1) ? "true" : "false", shared ? "stated" : "inferred"),
                "installments" => installments ? L.field("true", "stated") : L.unknown
              ),
              "unknown" => ((owed && !owed_unknown) ? [] : ["outstanding_balance"]) + (installments ? UNKNOWN_FACTS : UNKNOWN_FACTS - ["installment_principal"])
            })
            ops << facility
            if credits.size > 1
              credits.each do |card|
                currency = card.currency || facility_currency
                settles = settlement_currency && currency != settlement_currency
                relationships = [{"type" => "draws_on", "target" => facility["ref"]}]
                relationships << {"type" => "settles_into", "target" => facility["ref"], "detail" => {"currency" => settlement_currency, "mode" => partial ? "partial" : "full"}} if settles
                ops << {
                  "ref" => ref.call, "operation" => "payment_instrument.create", "entity" => "payment_instrument", "selected" => true,
                  "relationships" => relationships, "depends_on" => [facility["ref"]],
                  "fields" => {
                    "label" => L.field("#{currency} #{@types["credit_card"]}".first(60), "inferred"),
                    "currency" => L.field(currency, card.currency ? "stated" : "inferred"),
                    "settles_into" => settles ? L.field(settlement_currency, "stated") : L.unknown,
                    "settlement_mode" => if settles
                                           L.field(partial ? "partial" : "full", "stated")
                                         else
                                           L.unknown
                                         end
                  },
                  "unknown" => %w[last4 card_number]
                }
              end
            end
          else
            credits.each do |card|
              ops << L.derive({
                "ref" => ref.call, "operation" => "credit_facility.create", "entity" => "credit_facility", "selected" => true, "relationships" => [], "depends_on" => [],
                "fields" => {
                  "name" => L.field("#{name_of(card.institution, "credit_card")}#{" #{card.currency}" if card.currency}".first(60), "inferred"),
                  "institution" => card.institution ? L.field(label_of(card.institution), "stated") : L.unknown,
                  "account_type" => L.field("credit_card", "stated"),
                  "credit_limit" => L.unknown, "available_credit" => L.unknown, "outstanding_balance" => L.unknown, "balance_date" => L.unknown,
                  "currency" => L.field(card.currency || facility_currency, card.currency ? "stated" : "inferred"),
                  "shared" => L.field("false", "inferred"), "installments" => installments ? L.field("true", "stated") : L.unknown
                },
                "unknown" => %w[outstanding_balance credit_limit] + UNKNOWN_FACTS
              })
            end
          end
        end
        [ops, ops.any?]
      end

      private

      def zh? = @locale.start_with?("zh")

      def label_of(inst) = if inst
                             zh? ? inst.zh : inst.en
                           else
                             ""
                           end

      def name_of(inst, type) = [label_of(inst), @types[type] || type].compact.reject(&:empty?).join(zh? ? "" : " ").first(60)

      def currency_word(text) = CURRENCY_WORDS.find { |re, _| re.match?(text) }&.last

      def institutions_in(text)
        INSTITUTIONS.each_with_index.flat_map do |inst, rank|
          text.to_enum(:scan, inst.pattern).map { {at: Regexp.last_match.begin(0), finish: Regexp.last_match.end(0), rank: rank, inst: inst} }
        end.sort_by { |h| [h[:at], h[:rank]] }
      end

      # The institution named closest before an account word: the match ending last, then the longest, then the
      # registry's own order (curated entries before bulk imports that reuse the same name).
      def institution_before(insts, at)
        insts.select { |i| i[:at] < at }.min_by { |i| [-i[:finish], i[:at], i[:rank]] }&.dig(:inst)
      end

      # The text between the last clause break and an account word, without institution names.
      def introduction_window(window)
        cut = %w[， , 。 ； ;].map { |c| window.rindex(c) || -1 }.max
        local = (cut >= 0) ? window[(cut + 1)..] : window
        INSTITUTIONS.reduce(local) { |acc, inst| acc.gsub(Regexp.new(inst.pattern.source, Regexp::IGNORECASE), " ") }
      end

      def institution_before?(window) = INSTITUTIONS.any? { |inst| /(?:#{inst.pattern.source})\s*\z/i.match?(window) }

      def mentions(text)
        insts = institutions_in(text)
        raw = []
        TYPE_WORDS.each do |pattern, type|
          text.to_enum(:scan, pattern).each do
            match = Regexp.last_match
            at = match.begin(0)
            finish = match.end(0)
            next if raw.any? { |r| at < r.finish && finish > r.at }
            window = text[[0, at - 40].max...at]
            cut = %w[， , 。 ； ;].map { |c| window.rindex(c) || -1 }.max
            local = (cut >= 0) ? window[(cut + 1)..] : window
            local = INSTITUTIONS.reduce(local) { |acc, inst| acc.gsub(Regexp.new(inst.pattern.source, Regexp::IGNORECASE), " ") }
            next unless [INTRODUCES.match?(local), local.strip.empty? && institution_before?(window)].any?
            currency = local.match(CURRENCY_BEFORE)&.then { |m| currency_word(m[1]) }
            inst = institution_before(insts, at)
            raw << Mention.new(type: type, at: at, finish: finish, currency: currency, institution: inst, type_state: "stated")
          end
        end
        spans = insts.map { |i| [i[:at], i[:finish]] }
        text.to_enum(:scan, GENERIC_WORDS).each do
          match = Regexp.last_match
          at = match.begin(0)
          finish = match.end(0)
          next if raw.any? { |r| at < r.finish && finish > r.at } || spans.any? { |a, f| at < f && finish > a }
          window = text[[0, at - 40].max...at]
          next unless institution_before?(window)
          local = introduction_window(window)
          next unless INTRODUCES.match?(local)
          inst = institution_before(insts, at)
          raw << Mention.new(type: inst&.hint, at: at, finish: finish, currency: local.match(CURRENCY_BEFORE)&.then { |m| currency_word(m[1]) },
            institution: inst, type_state: "inferred")
        end
        insts.each do |found|
          inst = found[:inst]
          next unless inst.hint && INSTITUTION_ALONE_AFTER.match?(text[found[:finish]..])
          next if raw.any? { |r| r.institution == inst || (found[:at] < r.finish && found[:finish] > r.at) }
          next unless INTRODUCES.match?(introduction_window(text[[0, found[:at] - 40].max...found[:at]]))
          raw << Mention.new(type: inst.hint, at: found[:at], finish: found[:finish], currency: nil, institution: inst, type_state: "inferred")
        end
        raw.sort_by(&:at)
      end

      def amounts(text)
        out = []
        text.to_enum(:scan, NUMBER).each do
          match = Regexp.last_match
          at = match.begin(0)
          before = text[[0, at - 24].max...at]
          after = text[match.end(0), 24].to_s
          next if after.match?(/\A\s*(?:年|月|日(?![元圓币幣])|号|號|天|个月|個月|%|％|位|期)/) || before.match?(/(?:尾号|尾號|ending\s*in|last\s*4)\s*\z/i)
          unprefixed = before.sub(AMOUNT_PREFIX, "")
          label = after.match?(/\A\s*(?:(?:USD|CNY|RMB|EUR|GBP)\s+)?(?:outstanding|owed)\b/i) ? "outstanding_balance" : LABELS.find { |re, _| re.match?(unprefixed) }&.last
          next unless label
          minor = L.to_minor(match[1])
          next unless minor
          minor *= 10_000 if %w[万 萬].include?(match[2])
          minor *= 1000 if %w[k K].include?(match[2])
          word = before[AMOUNT_PREFIX, 1] || after[AMOUNT_SUFFIX, 1]
          currency = word && AMOUNT_CURRENCY_CODES[word.downcase.squish]
          out << Labeled.new(label: label, minor: minor, at: at, currency: currency)
        end
        out
      end
    end
  end
end
