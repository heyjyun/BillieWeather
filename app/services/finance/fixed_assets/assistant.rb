module Finance
  module FixedAssets
    # Billie on the Fixed Assets page, following the global Billie interaction contract
    # (docs/architecture/fixed-assets.md § Billie): one message becomes
    #
    #   knowledge         — an answer from the person's own data, computed by the deterministic services
    #   action            — a clear instruction becomes a structured action (typed, allowlisted) shown as an
    #                       editable preview; nothing changes until the person confirms it
    #   answer_to_action  — an incomplete or exploratory message gets an answer plus optional suggested actions
    #
    # NL → intent recognition → structured action → editable preview → validation → confirmation → execution
    # → UI refresh. Intent recognition is local rules (System 0/1, no model call). Extraction of an asset from
    # free text reuses Drafting: local rules, or BillieWeather AI only when the person ticked consent for that
    # request. The model never executes anything: actions run through the same controllers, validations,
    # tenant scoping, idempotency and audit history as the forms.
    class Assistant
      ACTIONS = %w[fixed_asset.create fixed_asset.valuation.create fixed_asset.loan.link financing.open].freeze
      Reply = Data.define(:kind, :intent, :answer, :figures, :action, :suggestions) do
        def to_h = super.transform_values { |v| v.is_a?(Data) ? v.to_h : v }
      end
      Action = Data.define(:type, :params, :asset_id)

      ADD = /\b(add|create|record|track|register)\b/i
      BOUGHT = /\b(bought|purchased|got|acquired|picked up|leased)\b|买了|購買|买入|購入|買った|구입|샀|compr[ée]/i
      VALUE_UPDATE = /\b(update|set|change|revalue)\b.*\b(value|worth|valuation)\b|\bis (now )?worth\b|估值|市值|価値|시세|valor/i
      LINK_LOAN = /\b(link|attach|associate|connect)\b.*\b(loan|mortgage|financing|liabilit)/i
      PRINCIPAL = /\b(extra|additional|prepay|pay ?off|early)\b.*\b(principal|payments?|loan|mortgage|month|monthly|year)\b|\bpay(ing)? (an )?extra\b|提前还款|繰上げ返済|중도상환/i
      FINANCING = /\b(amorti[sz]ation|refinanc|loan calculator|interest (rate|saving)|monthly payment|afford|compare (loans|offers))|\binterest\b.*\bsav/i
      ESTIMATE = /\b(estimate|what('?s| is) .* worth|market value|resale)\b/i
      DEBT_Q = /\b(debt|owe|outstanding|liabilit)/i
      EQUITY_Q = /\b(equity|net worth)\b|净值|權益|자본/i
      VALUE_Q = /\b(total|worth|value|how much)\b|总值|總值|価値|가치/i
      AMOUNT = /(?:[$€£¥]|USD|EUR|GBP|CNY|JPY)?\s?(\d{1,3}(?:[,\s]\d{3})+|\d+)(?:\.(\d{1,2}))?\s?(k|K|万)?/

      def initialize(user:, portfolio:, consent: false, today: user.finance_today)
        @user, @portfolio, @consent, @today = user, portfolio, consent, today
      end

      def respond(text)
        text = text.to_s.gsub(/\p{Cc}/, " ").squish.first(Drafting::MAX_TEXT)
        return reply(:knowledge, "empty", I18n.t("billie.fixed_assets.billie.empty")) if text.empty?
        asset = find_asset(text)
        if LINK_LOAN.match?(text) then link_loan(text, asset)
        elsif VALUE_UPDATE.match?(text) && asset then update_value(text, asset)
        elsif PRINCIPAL.match?(text) || FINANCING.match?(text) then financing(text, asset)
        elsif ESTIMATE.match?(text) && asset then estimate(asset)
        elsif ADD.match?(text) && !question?(text) then create(text, clear: true)
        elsif BOUGHT.match?(text) && !question?(text) then create(text, clear: false)
        elsif asset then about(asset)
        elsif DEBT_Q.match?(text) || EQUITY_Q.match?(text) || VALUE_Q.match?(text) || question?(text) then portfolio_answer(text)
        else create(text, clear: false)
        end
      end

      # A short asset name from a sentence ("I bought a Tesla Model 3 for $42,000" → "Tesla Model 3"; "添加一套价值50万美元的房产"
      # → "房产"); nil when nothing name-like is left. Used by the global fixed_asset.create command (BillieCommand).
      def self.name_from(text)
        stripped = text.to_s.gsub(/\p{Cc}/, " ").gsub(NAME_AMOUNT, " ").gsub(CURRENCY_WORDS, " ").squish
        stripped = stripped.sub(COMMAND_WORDS, "").sub(BOUGHT_PREFIX, "").sub(TRAILING, "").gsub(CJK_FILLER, "").squish
        stripped = stripped.sub(/\A(?:for|worth|at)\s+/i, "").sub(/\s+(?:for|worth|at)\z/i, "").sub(/[.,!?。，！？]+\z/, "").squish
        (stripped.empty? || stripped.length > 80) ? nil : stripped
      end

      private

      def question?(text) = text.end_with?("?", "？") || text.match?(/\A(how|what|which|when|why|is|are|do|does|can|show)\b/i)

      def reply(kind, intent, answer, figures: [], action: nil, suggestions: [])
        Reply.new(kind: kind, intent: intent, answer: answer, figures: figures, action: action, suggestions: suggestions)
      end

      def money(amount, currency) = amount && ApplicationController.helpers.finance_money(amount, currency)

      COMMAND_WORDS = /\A\s*(?:please\s+)?(?:add|create|record|track|register)\s+(?:my|a|an|the|our)?\s*/i
      BOUGHT_PREFIX = /\A\s*(?:i|we)\s+(?:just\s+)?(?:bought|purchased|got|acquired|picked up|leased)\s+(?:a|an|the|my|our)?\s*/i
      TRAILING = /\s+(?:as|for)\s+(?:a|an|my|our)?\s*(?:business|personal|investment|work)?\s*(?:asset|use|purposes)?\b.*\z|\s+(?:last|this|yesterday|today|in|on|for|at)\b.*\z/i

      CJK_FILLER = /(?:添加|新增|记录|記錄|登记|登記|我(?:们|們)?|刚|剛|买了|買了|购买了?|購買了?|花了|一套|一辆|一輛|一台|一个|一個|一块|一塊|价值|價值|值|的|了|今天|昨天|上个月|上個月|这个月|這個月|美元|美金|人民币|人民幣|元|块|塊|刀)/
      # Money in a sentence, but not model numbers ("Model 3", "iPhone 15"): a currency sign, thousands separators,
      # 3+ digits, or a k/万 multiplier.
      NAME_AMOUNT = /(?:[$€£¥]\s?\d[\d,.]*\s?(?:k|K|万)?)|\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?\s?(?:k|K|万)|(?<![\p{L}\d])\d{3,}(?:\.\d+)?/
      CURRENCY_WORDS = /\b(?:USD|EUR|GBP|CNY|JPY|dollars?|bucks)\b|[$€£¥]/i

      # "Add my MacBook Pro as a business asset" → "MacBook Pro". Falls back to the draft's own name.
      def clean_name(text, drafted)
        candidate = text.sub(COMMAND_WORDS, "").sub(BOUGHT_PREFIX, "").sub(TRAILING, "").squish
        candidate = candidate.sub(/[.!?。！？]+\z/, "")
        return drafted if candidate.empty? || candidate.length > 80
        (drafted.blank? || drafted == text || drafted.length > candidate.length) ? candidate : drafted
      end

      # The asset the message names: the longest asset name (or name word of 4+ letters) found in the text.
      def find_asset(text)
        down = text.downcase
        held = @portfolio.assets.reject(&:disposed?)
        held.select { |a| down.include?(a.name.downcase) }.max_by { |a| a.name.length } ||
          held.find { |a| a.name.downcase.scan(/[[:alnum:]]{4,}/).any? { |word| down.match?(/\b#{Regexp.escape(word)}\b/) } }
      end

      def portfolio_answer(text)
        s = @portfolio.summary
        if s[:held].zero?
          return reply(:answer_to_action, "portfolio", I18n.t("billie.fixed_assets.billie.no_assets"), suggestions: [{type: "open_quick_add"}])
        end
        figures = [{key: "total_value", value: money(s[:total_value], s[:currency]), unknown: s[:value_unknown]},
          {key: "outstanding_debt", value: money(s[:outstanding_debt], s[:currency]), unknown: s[:debt_unknown]},
          {key: "net_equity", value: s[:net_equity] ? money(s[:net_equity], s[:currency]) : nil, unknown: s[:complete] ? 0 : 1}]
        figures = figures.select { |f| f[:key] == "outstanding_debt" } if DEBT_Q.match?(text) && !EQUITY_Q.match?(text)
        figures = figures.select { |f| f[:key] == "net_equity" } if EQUITY_Q.match?(text)
        answer = I18n.t("billie.fixed_assets.billie.portfolio", count: s[:held])
        answer += " #{I18n.t("billie.fixed_assets.billie.incomplete")}" unless s[:complete]
        reply(:knowledge, "portfolio", answer, figures: figures)
      end

      def about(asset)
        m = @portfolio.metrics_for(asset)
        figures = [{key: "current_value", value: money(m[:current_value], asset.currency)}, {key: "outstanding_debt", value: money(m[:liabilities], asset.currency)},
          {key: "net_equity", value: money(m[:equity], asset.currency)}]
        suggestions = []
        suggestions << {type: "estimate_value", asset_id: asset.id} if m[:current_value].nil?
        suggestions << {type: "set_financing", asset_id: asset.id} if asset.financing_unspecified?
        reply(:knowledge, "asset", I18n.t("billie.fixed_assets.billie.about", name: asset.name), figures: figures, suggestions: suggestions)
      end

      def create(text, clear:)
        draft = Drafting.new(user: @user, consent: @consent, today: @today).from_text(text)
        params = draft.attributes.compact.transform_keys(&:to_s)
        params["name"] = clean_name(text, params["name"].to_s).first(100)
        params["asset_type"] = Taxonomy.guess_type(text)
        params["category"] = Taxonomy.category_for(params["asset_type"]) || params["category"] if params["asset_type"]
        params["current_value"] = draft.valuation&.dig(:amount)&.to_s("F")
        params["asset_use"] = "business" if text.match?(/\b(business|work|company|client)\b/i)
        params["financing_choice"] = "add_new" if text.match?(/\b(loan|financ|mortgage|lease)\b/i)
        params.compact!
        action = Action.new(type: "fixed_asset.create", params: params, asset_id: nil)
        if clear
          reply(:action, "create", I18n.t("billie.fixed_assets.billie.create_preview"), action: action)
        else
          name = params["name"].presence || I18n.t("billie.fixed_assets.billie.this_asset")
          suggestions = [{type: "create", params: params}]
          suggestions << {type: "estimate_value"} unless params["current_value"]
          suggestions << {type: "financing"} if params["financing_choice"]
          reply(:answer_to_action, "create", I18n.t("billie.fixed_assets.billie.offer_create", name: name), action: action, suggestions: suggestions)
        end
      end

      def update_value(text, asset)
        amount = amount_in(text)
        unless amount
          return reply(:answer_to_action, "valuation", I18n.t("billie.fixed_assets.billie.value_needs_amount", name: asset.name),
            suggestions: [{type: "estimate_value", asset_id: asset.id}])
        end
        reply(:action, "valuation", I18n.t("billie.fixed_assets.billie.value_preview", name: asset.name),
          action: Action.new(type: "fixed_asset.valuation.create", params: {"amount" => amount.to_s("F"), "valued_on" => @today.iso8601, "source" => "manual"}, asset_id: asset.id))
      end

      def link_loan(text, asset)
        loans = BankAccount.where(user_id: @user.id, archived_at: nil).select(&:liability?)
        down = text.downcase
        loan = loans.find { |l| down.include?(l.display_name.to_s.downcase) } ||
          loans.find { |l| l.display_name.to_s.downcase.scan(/[[:alnum:]]{4,}/).any? { |w| down.include?(w) && !asset&.name.to_s.downcase.include?(w) } }
        if asset.nil? || loan.nil?
          return reply(:answer_to_action, "link_loan", I18n.t("billie.fixed_assets.billie.link_needs", asset: asset&.name || "—", loan: loan&.display_name || "—"),
            suggestions: (asset ? [{type: "set_financing", asset_id: asset.id}] : [{type: "open_quick_add"}]))
        end
        reply(:action, "link_loan", I18n.t("billie.fixed_assets.billie.link_preview", asset: asset.name, loan: loan.display_name),
          action: Action.new(type: "fixed_asset.loan.link", params: {"loan_account_id" => loan.id.to_s, "loan_name" => loan.display_name}, asset_id: asset.id))
      end

      def financing(text, asset)
        tool = if text.match?(/refinanc/i) then "refinance"
        elsif PRINCIPAL.match?(text) then "early_payoff"
        elsif text.match?(/afford/i) then "affordability"
        else "calculator"
        end
        answer = I18n.t("billie.fixed_assets.billie.financing", tool: I18n.t("billie.fixed_assets.financing_engine.tools.#{tool}"))
        answer += " #{I18n.t("billie.fixed_assets.billie.record_payment_note")}" if PRINCIPAL.match?(text) && text.match?(/\b(record|made|paid)\b/i)
        reply(:answer_to_action, "financing", answer, action: Action.new(type: "financing.open", params: {"tool" => tool}, asset_id: asset&.id),
          suggestions: [{type: "financing", tool: tool, asset_id: asset&.id}])
      end

      def estimate(asset)
        result = ValuationEngine.new(asset: asset, today: @today).estimate
        answer = if result.estimated?
          I18n.t("billie.fixed_assets.billie.estimate_ready", name: asset.name, amount: money(result.amount, result.currency))
        else
          I18n.t("billie.fixed_assets.billie.estimate_unavailable", name: asset.name)
        end
        reply(:answer_to_action, "estimate", answer, suggestions: [{type: "estimate_value", asset_id: asset.id}])
      end

      def amount_in(text)
        match = text.match(/(?:to|=|at|is now worth|worth)\s*(?:[$€£¥]|[A-Z]{3})?\s*([\d.,\s]+\d)\s*(k|K|万)?/) || text.match(AMOUNT)
        return unless match
        value = Input.money(match[1].to_s.delete(" "))
        return unless value.is_a?(BigDecimal) && value.positive?
        multiplier = {"k" => 1000, "K" => 1000, "万" => 10_000}[match[2].to_s] || 1
        value * multiplier
      end
    end
  end
end
