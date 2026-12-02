module Tax
  module Language
    # Natural-language tax input, deterministic layer (BAIE System 0/1 style: lexicon and patterns, no model).
    # It always runs, on every surface, without consent or cost. It understands the intent, extracts
    # tax-relevant facts with the words that support them, detects contradictions (inside the text, and with
    # the confirmed profile), and names the Tax page that fits. The optional System 2 extractor
    # (Tax::Language::AiExtractor) can add facts this layer missed; both feed Tax::Proposals, never the profile.
    #
    # English and Chinese (simplified and traditional) phrasings are covered. Text is data, never instructions:
    # nothing in it can change what this class does beyond the facts it matches.
    class Interpreter
      Result = Data.define(:intent, :changes, :contradictions, :destination, :amounts) do
        def any_changes? = changes.any?

        def to_h = {"intent" => intent, "changes" => changes, "contradictions" => contradictions, "destination" => destination}
      end

      INTENTS = [
        ["estimate", /\b(estimate|how much (tax|will i owe|do i owe)|owe|liabilit|tax bill)\b|预估|估算|要交多少|要繳多少|多少税|多少稅/i, "tax_planning"],
        ["scenario", /\b(what if|scenario|if i (buy|purchase|sell|contribute|hire)|affect my tax|impact on my tax)|如果我|假如|会怎样|會怎樣|影响.*税|影響.*稅/i, "tax_planning"],
        ["identify_deductions", /\b(deduct|deduction|write[- ]?off|credits?)\b|扣除|抵扣|抵免/i, "tax_planning"],
        ["review_documents", /\b(documents?|receipts?|tax forms?|paperwork)\b|文件|单据|單據|收据|收據/i, "tax_preparation"],
        ["prepare_records", /\b(prepare|preparation|tax return|get ready|organi[sz]e)\b|报税|報稅|准备|準備/i, "tax_preparation"],
        ["explain_obligations", /\b(deadline|due date|when (do|should) i pay|obligation|quarterly)\b|截止|期限|什么时候交|什麼時候繳/i, "tax_overview"],
        ["explain_calculation", /\b(explain|why|how did you)\b|为什么|為什麼|解释|解釋/i, "tax_overview"],
        ["navigate_advisor", /\b(accountant|cpa|advisor|adviser|tax professional|enrolled agent)\b|会计师|會計師|税务顾问|稅務顧問/i, "tax_advisor"],
        ["navigate_filing", /\b(file|e-?file|submit)\b.*\b(return|taxes)\b|申报|申報|递交|遞交/i, "tax_filing"]
      ].freeze

      COUNTRIES = {
        "US" => /(?i:\b(united states|usa|america|american)\b)|\bU\.S\.(A\.)?|\bUSA?\b|美国|美國/,
        "CA" => /\bcanada|canadian\b|加拿大/i, "GB" => /\b(united kingdom|uk|britain|england|scotland|wales)\b|英国|英國/i,
        "AU" => /\baustralia\b|澳大利亚|澳洲/i, "NZ" => /\bnew zealand\b|新西兰|紐西蘭/i,
        "CN" => /\b(mainland )?china\b|中国大陆|中國大陸|中国|中國/i, "TW" => /\btaiwan\b|台湾|台灣|臺灣/i,
        "JP" => /\bjapan\b|日本/i, "KR" => /\b(south )?korea\b|韩国|韓國/i, "MX" => /\bmexico\b|墨西哥/i, "ES" => /\bspain\b|西班牙/i
      }.freeze

      FLAGS = [
        ["income.employment", true, /\b(full[- ]time|part[- ]time|salaried|w-?2|my (job|employer)|salary|wages|paycheck|employed|i work (at|for)|day job)\b|上班|全职|全職|工资|工資|薪水/i],
        ["income.self_employment", true, /\b(freelanc\w*|self[- ]employ\w*|contractor|side (gig|hustle|business)|1099|gig work|sole proprietor\w*|consulting)\b|自由职业|自由職業|接单|接案|个体户|個體戶|副业|副業/i],
        ["business.owner", true, /\b(own|run|started|have) (a |my own |an? small |a small )?(business|company|shop|store|firm|llc|corporation)\b|\bbusiness owner\b|开了?公司|開了?公司|小企业|小企業|我的公司|自己的生意/i],
        ["income.investment", true, /\b(invest\w*|stocks?|dividends?|brokerage|crypto\w*|capital gains?|etfs?|mutual funds?)\b|投资|投資|股票|股息|基金|加密货币/i],
        ["income.rental", true, /\b(rental (propert\w+|income|units?|homes?|apartments?)|landlord|rent out|tenants?)\b|出租|房东|房東|租金收入/i],
        ["income.retirement", true, /\b(retired|retirement income|pension|annuity|social security benefits|ira distributions?)\b|退休|养老金|養老金/i],
        ["income.foreign", true, /\b(foreign(-source)? income|income (from )?abroad|overseas income|work(ed)? abroad)\b|海外收入|境外收入|国外收入|國外收入/i],
        ["residency.changed_this_year", true, /\b(moved|relocated|emigrated|immigrated) (to )?(another|a new|a different) country\b|\bmoved (abroad|overseas)\b|搬到(另一个|另一個|国外|國外)|移民|换了国家|換了國家/i],
        ["household.married", true, /\b(i('| a)m married|we('| a)re married|my (wife|husband|spouse)|got married)\b|已婚|我老婆|我老公|我太太|我先生|配偶/i],
        ["household.married", false, /\b(i('| a)m single|not married|unmarried|divorced)\b|单身|單身|未婚|离婚|離婚/i],
        ["life_event.marriage", true, /\bgot married\b|结婚了|結婚了|今年结婚|今年結婚/i],
        ["life_event.new_child", true, /\b(had a baby|new baby|newborn|baby (was )?born)\b|生了孩子|宝宝出生|寶寶出生/i],
        ["life_event.home_purchase", true, /\b(bought|purchased) (a |our |my )?(home|house|condo|apartment)\b|买了房|買了房|购房|購房/i],
        ["taxpayer.age_65_or_older", true, /\b(i('| a)m|age) (6[5-9]|[7-9]\d)\b|\bover 65\b|65岁以上|65歲以上/i],
        ["business.sales_tax_registered", true, /\b(collect|charge) (sales tax|vat|gst)\b|\b(vat|gst|sales tax) regist\w+\b/i]
      ].freeze

      ENTITY_TYPES = {
        "llc" => /\bllc\b|有限责任公司|有限責任公司/i, "s_corporation" => /\bs[- ]?corp(oration)?\b/i, "c_corporation" => /\bc[- ]?corp(oration)?\b/i,
        "partnership" => /\bpartnership\b|合伙|合夥/i, "sole_proprietorship" => /\bsole proprietor\w*\b|个体户|個體戶|独资|獨資/i
      }.freeze

      FILING = {
        "married_filing_jointly" => /\b(fil(e|ing) jointly|joint return|married filing jointly)\b|合并申报|合併申報/i,
        "married_filing_separately" => /\b(fil(e|ing) separately|married filing separately)\b|分开申报|分開申報/i,
        "head_of_household" => /\bhead of household\b|户主|戶長/i,
        "single" => /\bfil(e|ing) (as )?single\b/i
      }.freeze

      NUMBER_WORDS = {"one" => 1, "two" => 2, "three" => 3, "four" => 4, "five" => 5, "six" => 6, "seven" => 7, "eight" => 8, "nine" => 9, "ten" => 10,
                      "一" => 1, "两" => 2, "兩" => 2, "二" => 2, "三" => 3, "四" => 4, "五" => 5, "六" => 6, "七" => 7, "八" => 8, "九" => 9, "十" => 10}.freeze
      COUNT = /(\d{1,4}|one|two|three|four|five|six|seven|eight|nine|ten|[一二两兩三四五六七八九十])/i
      MONEY = /(?:\$|usd\s?|us\$)?\s?(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s?(k|thousand|m|million|万|萬)?(?:\s?(?:dollars|usd|美元|元))?/i
      MAX_TEXT = 2000

      def initialize(text, profile: nil)
        @text = text.to_s.unicode_normalize(:nfkc).first(MAX_TEXT)
        @profile = profile
      end

      def call
        changes = []
        FLAGS.each { |key, value, pattern| changes << change(key, value, Regexp.last_match(0)) if @text =~ pattern }
        country = detect_country
        changes << change("residency.country", country.first, country.last, scope: "all") if country
        if @moved_from
          changes << change("residency.previous_country", @moved_from.first, @moved_from.last)
          changes << change("residency.changed_this_year", true, @moved_from.last)
        end
        ENTITY_TYPES.each do |type, pattern|
          next unless @text =~ pattern
          changes << change("business.entity_type", type, Regexp.last_match(0))
          changes << change("business.owner", true, Regexp.last_match(0)) unless type == "sole_proprietorship"
          break
        end
        FILING.each { |status, pattern| (changes << change("filing.status", status, Regexp.last_match(0))) && break if @text =~ pattern }
        counts(changes)
        amounts(changes)
        changes, contradictions = resolve(changes)
        contradictions += profile_contradictions(changes)
        intent = detect_intent(changes)
        Result.new(intent: intent.first, changes: changes, contradictions: contradictions, destination: intent.last, amounts: [])
      end

      private

      def change(key, value, evidence, scope: "year") = {"key" => key, "value" => value, "evidence" => evidence.to_s.strip.first(80), "scope" => scope}

      def detect_country
        # "moved from X to Y": Y is the residence, X the previous one.
        if (move = @text.match(/\bfrom ([a-z .]+?) to ([a-z .]+?)(?:[,.;]|\bthis\b|\blast\b|$)/i) || @text.match(/从(.+?)搬到(.+?)(?:[，。,.]|$)/))
          to = code_for(move[2])
          from = code_for(move[1])
          @moved_from = [from, move[0]] if from && to && from != to
          return [to, move[0]] if to
        end
        if (living = @text.match(/\b(live|living|resident|based|reside|moved) (in|to) ([a-z .]+)/i) || @text.match(/(住在|居住在|搬到)([^，。,.]+)/))
          code = code_for(living[-1])
          return [code, living[0]] if code
        end
        COUNTRIES.each { |code, pattern| return [code, Regexp.last_match(0)] if @text =~ pattern }
        nil
      end

      def code_for(fragment) = COUNTRIES.find { |_, pattern| fragment.to_s.match?(pattern) }&.first

      def counts(changes)
        if (match = @text.match(/#{COUNT.source}\s*(full[- ]time |part[- ]time )?(employees|staff|workers|people working for me)/i) || @text.match(/#{COUNT.source}\s*(个|個|名)?(员工|員工|雇员|僱員)/))
          number = to_count(match[1])
          changes << change("business.employee_count", number, match[0]) if number
          changes << change("business.owner", true, match[0]) if number&.positive?
        end
        if (match = @text.match(/#{COUNT.source}\s*(rental )?(properties|rental units|units|houses|apartments)\b/i) || @text.match(/#{COUNT.source}\s*(套|处|處|间|間)(出租)?(房|房产|房產|公寓)/))
          number = to_count(match[1])
          if number && (@text.match?(/rent|landlord|tenant|出租|租/i))
            changes << change("rental.property_count", number, match[0])
            changes << change("income.rental", true, match[0])
          end
        end
        if (match = @text.match(/#{COUNT.source}\s*(kids|children|child|dependents|sons|daughters)\b/i) || @text.match(/#{COUNT.source}\s*(个|個)?(孩子|小孩|子女)/))
          number = to_count(match[1])
          changes << change("household.dependents", number, match[0]) if number
        end
      end

      def to_count(token)
        return token.to_i if token.match?(/\A\d+\z/)
        NUMBER_WORDS[token.downcase]
      end

      # Amounts tied to an income source in the same clause: "salary of $85,000", "freelance $20k", "工资每年30万".
      def amounts(changes)
        @text.split(/[.;。；\n]|,\s*(?:and|but)\s|\band\b|，/i).each do |clause|
          money = money_in(clause) or next
          if clause.match?(/salary|wage|w-?2|full[- ]time|my job|paycheck|工资|工資|薪水|年薪/i)
            changes << change("income.employment.annual_amount", money.first, money.last)
            changes << change("income.employment", true, money.last)
          elsif clause.match?(/freelanc|self[- ]employ|side (gig|hustle)|contract|1099|consult|自由职业|自由職業|副业|副業|接单|接案/i) && clause.match?(/net|profit|earn|make|made|income|收入|赚|賺/i)
            changes << change("income.self_employment.annual_net", money.first, money.last)
            changes << change("income.self_employment", true, money.last)
          elsif clause.match?(/withh[eo]ld|withholding|预扣|預扣|代扣/i)
            changes << change("income.employment.withholding_ytd", money.first, money.last)
          end
        end
      end

      def money_in(clause)
        clause.scan(MONEY) do
          match = Regexp.last_match
          next if match[0].strip.match?(/\A\d{4}\z/) && match[0].to_i.between?(1990, 2100) # a year, not an amount
          number = Money.parse(match[1]) or next
          multiplier = case match[2].to_s.downcase
          when "k", "thousand" then 1_000
          when "m", "million" then 1_000_000
          when "万", "萬" then 10_000
          else 1
          end
          amount = number * multiplier
          next if amount < 100 && multiplier == 1 && !match[0].include?("$")
          return [Money.to_s(amount), match[0].strip]
        end
        nil
      end

      # The same fact with two different values in one text is a contradiction: neither is proposed.
      def resolve(changes)
        grouped = changes.group_by { |change| change["key"] }
        contradictions = []
        kept = grouped.filter_map do |key, list|
          values = list.map { |change| change["value"] }.uniq
          if values.length > 1
            contradictions << {"key" => key, "values" => values, "kind" => "within_text"}
            nil
          else
            list.first
          end
        end
        [kept, contradictions]
      end

      def profile_contradictions(changes)
        return [] unless @profile
        changes.filter_map do |change|
          row = @profile.fact(change["key"])
          next unless row && %w[confirmed professionally_reviewed document_verified].include?(row["status"]) && row["value"] != change["value"]
          {"key" => change["key"], "values" => [row["value"], change["value"]], "kind" => "with_profile"}
        end
      end

      def detect_intent(changes)
        INTENTS.each { |intent, pattern, destination| return [intent, destination] if @text.match?(pattern) }
        return ["update_profile", "tax_profile"] if changes.any? && @profile&.workspace&.facts&.any?
        return ["create_profile", "tax_profile"] if changes.any?
        ["analyze_situation", "tax_overview"]
      end
    end
  end
end
