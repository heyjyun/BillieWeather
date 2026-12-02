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
      Institution = Data.define(:id, :en, :zh, :currency, :pattern)

      INSTITUTIONS = [
        Institution.new("cmb", "China Merchants Bank", "招商银行", "CNY", /招商银行|招商銀行|招行|china merchants bank|\bcmb\b/i),
        Institution.new("icbc", "ICBC", "工商银行", "CNY", /工商银行|工商銀行|工行|\bicbc\b/i),
        Institution.new("ccb", "China Construction Bank", "建设银行", "CNY", /建设银行|建設銀行|建行|china construction bank|\bccb\b/i),
        Institution.new("boc", "Bank of China", "中国银行", "CNY", /中国银行|中國銀行|中行|bank of china/i),
        Institution.new("abc", "Agricultural Bank of China", "农业银行", "CNY", /农业银行|農業銀行|农行|agricultural bank of china/i),
        Institution.new("bocom", "Bank of Communications", "交通银行", "CNY", /交通银行|交通銀行|交行|bank of communications/i),
        Institution.new("spdb", "SPD Bank", "浦发银行", "CNY", /浦发银行|浦發銀行|浦发|\bspdb\b/i),
        Institution.new("citic", "China CITIC Bank", "中信银行", "CNY", /中信银行|中信銀行|citic/i),
        Institution.new("pingan", "Ping An Bank", "平安银行", "CNY", /平安银行|平安銀行|ping an bank/i),
        Institution.new("cgb", "China Guangfa Bank", "广发银行", "CNY", /广发银行|廣發銀行|广发|guangfa/i),
        Institution.new("cmbc", "China Minsheng Bank", "民生银行", "CNY", /民生银行|民生銀行|minsheng/i),
        Institution.new("cib", "Industrial Bank", "兴业银行", "CNY", /兴业银行|興業銀行|industrial bank/i),
        Institution.new("psbc", "Postal Savings Bank of China", "邮储银行", "CNY", /邮储银行|郵儲銀行|邮政储蓄|postal savings bank/i),
        Institution.new("hsbc", "HSBC", "汇丰银行", nil, /汇丰|滙豐|\bhsbc\b/i),
        Institution.new("chase", "Chase", "大通银行", "USD", /\bchase\b|大通银行/i),
        Institution.new("bofa", "Bank of America", "美国银行", "USD", /bank of america|\bbofa\b|\bboa\b|美国银行/i),
        Institution.new("wells", "Wells Fargo", "富国银行", "USD", /wells fargo|富国银行/i),
        Institution.new("citi", "Citibank", "花旗银行", nil, /citibank|\bciti\b|花旗/i),
        Institution.new("capone", "Capital One", "第一资本", "USD", /capital one/i),
        Institution.new("amex", "American Express", "美国运通", "USD", /american express|\bamex\b|美国运通/i)
      ].freeze

      TYPE_WORDS = [
        [/信用卡|credit\s*cards?/i, "credit_card"],
        [/储蓄卡|儲蓄卡|储蓄账户|儲蓄帳戶|储蓄帐户|定期存款|活期账户|存折|savings\s+accounts?|savings/i, "savings"],
        [/借记卡|借記卡|支票账户|checking\s+accounts?|checking|debit\s*cards?/i, "checking"],
        [/房贷|房貸|车贷|車貸|贷款|貸款|mortgage|\bloans?\b/i, "loan"],
        [/证券账户|股票账户|投资账户|brokerage(?:\s+account)?|investment\s+account/i, "investment"]
      ].freeze

      CURRENCY_WORDS = [
        [/人民币|人民幣|rmb|cny|yuan/i, "CNY"], [/美元|美金|usd|us\s*dollar|dollar/i, "USD"], [/港币|港幣|港元|hkd/i, "HKD"],
        [/欧元|歐元|eur|euro/i, "EUR"], [/英镑|英鎊|gbp|pound/i, "GBP"], [/日元|日圓|jpy|yen/i, "JPY"], [/新台币|台币|twd/i, "TWD"]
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
      DEFAULT_TYPE_NAMES = {"savings" => "Savings", "checking" => "Checking", "credit_card" => "Credit card", "loan" => "Loan", "investment" => "Investment", "cash" => "Cash"}.freeze
      UNKNOWN_FACTS = %w[installment_principal interest_rate repayment_schedule statement_balance card_number].freeze

      Mention = Data.define(:type, :at, :finish, :currency, :institution)
      Labeled = Data.define(:label, :minor, :at, :currency)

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
          balance = labeled.find { |a| a.label == "balance" && nearest.(a.at, found) == mention }
          currency = balance&.currency || mention.currency
          inferred = mention.institution&.currency || @book_currency
          ops << {
            "ref" => ref.(), "operation" => "account.create", "entity" => "account", "selected" => true, "relationships" => [], "depends_on" => [],
            "fields" => {
              "name" => L.field(name_of(mention.institution, mention.type), "inferred"),
              "institution" => mention.institution ? L.field(label_of(mention.institution), "stated") : L.unknown,
              "account_type" => L.field(mention.type, "stated"),
              "currency" => currency ? L.field(currency, "stated") : L.field(inferred, "inferred", note: mention.institution&.currency ? "currency_from_institution" : "currency_from_book"),
              "balance" => balance ? L.field(L.from_minor(balance.minor), "stated") : L.unknown,
              "balance_date" => balance ? L.field(@today, "inferred") : L.unknown
            },
            "unknown" => (balance ? [] : ["balance"]) + ["last4"]
          }
        end

        credits = found.select { |m| m.type == "credit_card" }
        if credits.any?
          limit = labeled.find { |a| a.label == "credit_limit" }
          available = labeled.find { |a| a.label == "available_credit" }
          owed = labeled.find { |a| a.label == "outstanding_balance" }
          currencies = credits.filter_map(&:currency)
          settlement_currency = settlement ? "CNY" : nil
          first_inst = credits.first.institution
          facility_currency = settlement_currency || (currencies.include?(first_inst&.currency.to_s) ? first_inst.currency : currencies.first) || first_inst&.currency || @book_currency
          facility_fields = lambda do |amount_currency|
            {
              "credit_limit" => limit ? L.field(L.from_minor(limit.minor), "stated") : L.unknown,
              "available_credit" => available ? L.field(L.from_minor(available.minor), "stated") : L.unknown,
              "outstanding_balance" => (owed && !owed_unknown) ? L.field(L.from_minor(owed.minor), "stated") : L.unknown(note: owed_unknown ? "owed_unknown_stated" : nil),
              "balance_date" => (available || owed) ? L.field(@today, "inferred") : L.unknown,
              "currency" => L.field(limit&.currency || available&.currency || amount_currency, (limit&.currency || available&.currency) ? "stated" : "inferred",
                note: settlement_currency ? "currency_settlement" : "currency_from_cards")
            }
          end
          if credits.size == 1 || shared
            facility = L.derive({
              "ref" => ref.(), "operation" => "credit_facility.create", "entity" => "credit_facility", "selected" => true, "relationships" => [], "depends_on" => [],
              "fields" => {
                "name" => L.field(name_of(first_inst, "credit_card"), "inferred"),
                "institution" => first_inst ? L.field(label_of(first_inst), "stated") : L.unknown,
                "account_type" => L.field("credit_card", "stated")
              }.merge(facility_fields.(facility_currency)).merge(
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
                  "ref" => ref.(), "operation" => "payment_instrument.create", "entity" => "payment_instrument", "selected" => true,
                  "relationships" => relationships, "depends_on" => [facility["ref"]],
                  "fields" => {
                    "label" => L.field("#{currency} #{@types["credit_card"]}".first(60), "inferred"),
                    "currency" => L.field(currency, card.currency ? "stated" : "inferred"),
                    "settles_into" => settles ? L.field(settlement_currency, "stated") : L.unknown,
                    "settlement_mode" => settles ? L.field(partial ? "partial" : "full", "stated") : L.unknown
                  },
                  "unknown" => %w[last4 card_number]
                }
              end
            end
          else
            credits.each do |card|
              ops << L.derive({
                "ref" => ref.(), "operation" => "credit_facility.create", "entity" => "credit_facility", "selected" => true, "relationships" => [], "depends_on" => [],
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
      def label_of(inst) = inst ? (zh? ? inst.zh : inst.en) : ""
      def name_of(inst, type) = [label_of(inst), @types[type] || type].reject(&:empty?).join(zh? ? "" : " ").first(60)

      def currency_word(text) = CURRENCY_WORDS.find { |re, _| re.match?(text) }&.last

      def institutions_in(text)
        INSTITUTIONS.flat_map { |inst| text.to_enum(:scan, inst.pattern).map { {at: Regexp.last_match.begin(0), inst: inst} } }.sort_by { |h| h[:at] }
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
            next unless INTRODUCES.match?(local) || (local.strip.empty? && institution_before?(window))
            currency = local.match(CURRENCY_BEFORE)&.then { |m| currency_word(m[1]) }
            inst = insts.reverse.find { |i| i[:at] < at }&.dig(:inst)
            raw << Mention.new(type: type, at: at, finish: finish, currency: currency, institution: inst)
          end
        end
        raw.sort_by(&:at)
      end

      def amounts(text)
        out = []
        text.to_enum(:scan, NUMBER).each do
          match = Regexp.last_match
          at = match.begin(0)
          before = text[[0, at - 24].max...at]
          after = text[match.end(0), 6].to_s
          next if after.match?(/\A\s*(?:年|月|日|号|號|天|个月|個月|%|％|位|期)/) || before.match?(/(?:尾号|尾號|ending\s*in|last\s*4)\s*\z/i)
          unprefixed = before.sub(/(US\$|\$|¥|￥|€|£|人民币|美元|rmb|cny|usd)\s*\z/i, "")
          label = LABELS.find { |re, _| re.match?(unprefixed) }&.last
          next unless label
          minor = L.to_minor(match[1])
          next unless minor
          minor *= 10_000 if %w[万 萬].include?(match[2])
          minor *= 1000 if %w[k K].include?(match[2])
          prefix = before[/(US\$|\$|¥|￥|€|£|人民币|美元|rmb|cny|usd)\s*\z/i, 1]
          suffix = after[/\A\s*(美元|美金|人民币|元|块|usd|cny|rmb|dollars?)/i, 1]
          word = prefix || suffix
          currency = if word.nil? then nil
          elsif %w[$ US$].include?(word) then "USD"
          elsif %w[¥ ￥].include?(word) then "CNY"
          elsif %w[元 块].include?(word) then nil
          else currency_word(word)
          end
          out << Labeled.new(label: label, minor: minor, at: at, currency: currency)
        end
        out
      end
    end
  end
end
