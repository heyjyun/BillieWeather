module Tax
  # Billie in the Tax Department (docs/architecture/tax-department.md, "Billie in Tax"): one entry point for the
  # Tax pages, the apps (ClientApi::V1::TaxAssistantController) and the command bar (BillieCommand tax.* handlers).
  #
  #   Natural Language to Answer  questions about the estimate, the calculation, deadlines and payments, missing
  #                               information, deductions to consider and readiness, answered from the
  #                               deterministic assessment (System 0). Amounts never come from a model.
  #   Natural Language to Action  profile updates, transaction tax-treatment reviews and planning scenarios become
  #                               a pending proposal (Tax::Proposals) the person reviews, edits and confirms.
  #   Clarification               when the request is ambiguous (e.g. a scenario without an amount).
  #
  # Optional AI (BAIE, only with consent for this request): the System 2 fact extractor adds facts to a proposal,
  # and Tax::Language::AiAnswerer may add a plain-language explanation to an answer. Without consent nothing is sent.
  # Text is data: nothing in it can change these rules.
  class Assistant
    Result = Data.define(:kind, :answer, :proposal, :question, :message, :intent) do
      def initialize(kind:, answer: nil, proposal: nil, question: nil, message: nil, intent: nil) = super

      def to_h = {"kind" => kind, "intent" => intent, "answer" => answer, "proposal" => proposal, "question" => question, "message" => message}.compact
    end

    MAX_TEXT = 2000
    QUESTION = /[?？]|\b(what|how|when|why|which|who|do i|can i|could i|should i|am i|is it|is there|will i|tell me|show me|explain)\b|吗|嗎|什么|什麼|怎么|怎麼|为什么|為什麼|多少|是否|能否|可以.*[吗嗎]|告诉我|告訴我/i
    REVIEW = /\b(review|classify|confirm|mark|categori[sz]e|go through|check)\b.{0,40}\b(transactions?|expenses?|income|records?|deposits?|treatments?)\b|(审核|审查|确认|分类|整理|檢查|检查).{0,10}(交易|支出|收入|记录|紀錄)|(審核|確認|分類).{0,10}(交易|支出|收入|紀錄)/i
    # Question topics the assistant recognizes itself (in addition to Tax::Language::Interpreter's intents).
    TOPICS = [
      ["navigate_filing", /\b(e-?file|file my (tax )?return|submit my (tax )?return|filing my return)\b|电子申报|電子申報|帮我申报|幫我申報/i],
      ["navigate_advisor", /\b(accountant|cpa|tax advisor|adviser|tax professional|enrolled agent)\b|会计师|會計師|税务顾问|稅務顧問/i],
      ["identify_deductions", /\b(deduct\w*|write[- ]?offs?|tax credits?|credits)\b|扣除|抵扣|抵免|减免|減免/i],
      ["explain_obligations", /\b(deadlines?|due dates?|when (is|are|do|should)\b.{0,30}\b(due|pay))\b|截止|期限|什么时候交|什麼時候繳/i]
    ].freeze
    MISSING = /\b(missing|what else|what do you need|still need|incomplete)\b|还缺|還缺|缺少|还需要|還需要/i
    PAYMENTS = /\b(paid|payments?|reserve|set aside|save for tax)\b|已缴|已繳|预留|預留|存多少/i
    SCENARIO_TYPES = [
      ["pretax_deferral", /\b(401\s?\(?k\)?|403\s?\(?b\)?|traditional ira|pre-?tax|retirement contribution|contribute)\b|退休(金)?(供款|缴费|繳費)|养老金缴|養老金繳/i],
      ["asset_sale", /\b(sell|sale of|selling)\b.{0,30}\b(stocks?|shares|house|home|property|asset|crypto|investment)\b|(卖|賣)(掉)?.{0,6}(股票|房|资产|資產|投资|投資)/i],
      ["defer_income", /\b(defer|delay|postpone|push)\b.{0,30}\b(income|invoice|payment|revenue)\b|(推迟|推遲|延后|延後).{0,6}(收入|收款)/i],
      ["extra_wages", /\b(raise|bonus|higher salary|more salary|pay rise|promotion)\b|加薪|奖金|獎金|涨工资|漲工資/i],
      ["extra_self_employment_income", /\b(more|extra|additional)\b.{0,30}\b(freelance|self-?employ\w*|side|consulting|1099|client)\b|(多赚|多賺|额外|額外|多接).{0,8}(收入|单|案|自由职业|自由職業)/i],
      ["business_expense", /\b(buy|purchase|spend|invest in)\b.{0,40}\b(equipment|laptop|computer|camera|vehicle|software|tools?|machine|office)\b|\b(business|work) (purchase|expense)\b|(买|買|购买|購買|添置).{0,10}(设备|設備|电脑|電腦|相机|相機|软件|軟體|工具|车|車)/i]
    ].freeze
    SCENARIO_WORDS = /\b(what if|if i|scenario|suppose|would it|plan to|thinking of|should i)\b|如果|假如|假设|假設|打算|计划|計劃/i
    MONEY = /(?:(?:US)?\$|USD\s?)\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?\s?(k|K|千|万|萬)?|(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?\s?(k|K|千|万|萬)?\s?(?:dollars|usd|美元|美金|刀|块|塊|元)|(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?\s?(k|K|千|万|萬)\b/i

    def initialize(user:, store:, subject_id:, tax_year:, today: Date.current)
      @user = user
      @store = store
      @subject_id = subject_id
      @tax_year = tax_year.to_i
      @today = today
    end

    def ask(text, ai_consent: false, expected_revision: nil)
      text = text.to_s.strip.first(MAX_TEXT)
      return Result.new(kind: "clarification", question: t("empty")) if text.empty?
      interpretation = Language::Interpreter.new(text, profile: profile).call
      intent = topic_intent(text) || interpretation.intent
      intent = nil if intent == "analyze_situation"

      return review(text, expected_revision) if text.match?(REVIEW)
      scenario_type = SCENARIO_TYPES.find { |_, pattern| text.match?(pattern) }&.first
      if intent == "scenario" || (scenario_type && text.match?(SCENARIO_WORDS))
        return scenario(text, scenario_type, expected_revision)
      end

      changes = interpretation.changes
      ai_note = nil
      if ai_consent && !text.match?(QUESTION)
        begin
          known = changes.map { |change| change["key"] }
          changes += Language::AiExtractor.new(user: @user, text: text, consent: true).call.reject { |fact| known.include?(fact["key"]) }
        rescue Language::AiExtractor::Unavailable => error
          ai_note = error.message
        end
      end
      if changes.any?
        proposal = persist("assistant_proposal", expected_revision) do |workspace|
          Proposals.create!(workspace, subject_id: @subject_id, tax_year: @tax_year, changes: changes,
            source: (ai_consent && ai_note.nil? && !text.match?(QUESTION)) ? "language+ai" : "language")
        end
        answer = text.match?(QUESTION) ? answer_for(intent, text, ai_consent: false) : nil
        return Result.new(kind: "proposal", intent: intent || "update_profile", proposal: present(proposal), answer: answer,
          message: interpretation.contradictions.any? ? t("contradiction", facts: interpretation.contradictions.map { |c| fact_label(c["key"]) }.join(", ")) : nil)
      end

      return Result.new(kind: "answer", intent: intent, answer: answer_for(intent, text, ai_consent: ai_consent)) if intent || text.match?(QUESTION) || text.match?(MISSING)
      Result.new(kind: "clarification", question: t("clarify"), message: ai_note && t("ai_unavailable"))
    end

    # Natural Language to Answer only (never writes, never uses AI): for read-only callers such as the command bar.
    def answer_only(text)
      text = text.to_s.strip.first(MAX_TEXT)
      intent = topic_intent(text) || Language::Interpreter.new(text, profile: profile).call.intent
      answer_for((intent == "analyze_situation") ? nil : intent, text, ai_consent: false)
    end

    # Confirms a pending proposal with the person's edits ({ref => {"value", "selected"}}). Returns the applied proposal.
    def confirm(proposal_id, edits: {}, expected_revision: nil)
      persist("assistant_confirmed", expected_revision) { |workspace| Proposals.confirm!(workspace, proposal_id, edits: edits, user: @user) }
    end

    def dismiss(proposal_id, expected_revision: nil)
      persist("proposal_dismissed", expected_revision) { |workspace| Proposals.dismiss!(workspace, proposal_id) }
    end

    # A pending proposal as preview items: [{ref, label, field, type, options, value, before, selected, ...}].
    def present(proposal)
      action = Proposals.action(proposal)
      items = case action
      when "profile.update"
        proposal["changes"].map do |change|
          definition = Knowledge.fact(change["key"])
          {"ref" => change["key"], "field" => change["key"], "label" => fact_label(change["key"]), "type" => input_type(definition),
           "options" => options_for(definition), "value" => change["value"], "display" => fact_display(change["key"], change["value"]),
           "before" => profile.value(change["key"]), "before_display" => profile.known?(change["key"]) ? fact_display(change["key"], profile.value(change["key"])) : nil, "consequential" => change["consequential"], "evidence" => change["evidence"], "selected" => true}.compact
        end
      when "transaction.review"
        entries = @user.finance_transactions.where(id: proposal["items"].map { |item| item["transaction_id"] }).index_by(&:id)
        current = workspace.mappings
        proposal["items"].filter_map do |item|
          entry = entries[item["transaction_id"]] or next
          {"ref" => item["transaction_id"].to_s, "field" => "tax_class", "type" => "enum", "options" => class_options, "value" => item["tax_class"],
           "label" => [I18n.l(entry.booked_on), entry.description.to_s.first(60), "#{entry.amount.to_s("F")} #{entry.denominated_currency.presence || currency}".strip].join(" · "),
           "before" => (before = current.dig(entry.id.to_s, "review_status") == "confirmed" ? current.dig(entry.id.to_s, "tax_class") : nil),
           "before_display" => before && I18n.t("billie.tax.classes.#{before}", default: before), "selected" => true}.compact
        end
      when "scenario.create"
        scenario = proposal["scenario"]
        [{"ref" => "type", "field" => "type", "label" => I18n.t("billie.tax.scenarios.type"), "type" => "enum", "value" => scenario["type"],
          "options" => Planning::SCENARIO_TYPES.keys.map { |type| {"value" => type, "label" => I18n.t("billie.tax.scenarios.types.#{type}")} }, "selected" => true},
          {"ref" => "amount", "field" => "amount", "label" => I18n.t("billie.tax.scenarios.amount"), "type" => "decimal", "value" => scenario["amount"], "selected" => true},
          {"ref" => "name", "field" => "name", "label" => I18n.t("billie.tax.scenarios.name"), "type" => "text", "value" => scenario["name"], "selected" => true}]
      end
      {"id" => proposal["id"], "action" => action, "summary" => proposal["summary"].presence || t("summaries.#{action.tr(".", "_")}", count: items.size),
       "source" => proposal["source"], "tax_year" => proposal["tax_year"], "revision" => workspace.revision, "items" => items}
    end

    def workspace = @workspace ||= @store.load

    def profile = @profile ||= Profile.new(workspace, subject_id: @subject_id, tax_year: @tax_year)

    def summary = @summary ||= Ledger.new(@user, workspace, subject_id: @subject_id, tax_year: @tax_year, currency: currency).summary

    def assessment = @assessment ||= Assessment.new(profile, summary: summary, today: @today).call

    private

    def currency = profile.currency

    def persist(action, expected_revision)
      result = @store.update(action: action, expected_revision: expected_revision) { |ws| yield ws }
      @workspace = @profile = @summary = @assessment = nil
      result
    end

    # ---- actions ------------------------------------------------------------------------------------------

    def review(text, expected_revision)
      learned = TransactionMapping.learned_rules(workspace)
      candidates = summary.rows.select do |_entry, mapping|
        %w[suggested needs_review].include?(mapping["review_status"]) && TransactionMapping.treatment(mapping["tax_class"]) != "excluded"
      end.first(Proposals::MAX_REVIEW_ITEMS)
      return Result.new(kind: "answer", intent: "review_transactions", answer: answer(t("review.none"), lines: [])) if candidates.empty?
      items = candidates.map { |entry, mapping| {"transaction_id" => entry.id, "tax_class" => (mapping["tax_class"] || TransactionMapping.suggest(entry, learned: learned).first)} }
      proposal = persist("assistant_proposal", expected_revision) do |ws|
        Proposals.create_review!(ws, subject_id: @subject_id, tax_year: @tax_year, items: items, source: "records")
      end
      Result.new(kind: "proposal", intent: "review_transactions", proposal: present(proposal))
    end

    def scenario(text, type, expected_revision)
      amount = money_in(text)
      return Result.new(kind: "clarification", intent: "scenario", question: t("scenario.which")) unless type
      return Result.new(kind: "clarification", intent: "scenario", question: t("scenario.how_much", type: I18n.t("billie.tax.scenarios.types.#{type}"))) unless amount
      draft = {"type" => type, "amount" => Money.to_s(amount)}
      comparison = Planning.compare(profile, summary, draft, today: @today)
      answer = scenario_answer(comparison)
      proposal = persist("assistant_proposal", expected_revision) do |ws|
        Proposals.create_scenario!(ws, subject_id: @subject_id, tax_year: @tax_year, scenario: draft, source: "language")
      end
      Result.new(kind: "proposal", intent: "scenario", proposal: present(proposal), answer: answer)
    end

    def topic_intent(text) = TOPICS.find { |_, pattern| text.match?(pattern) }&.first

    def money_in(text)
      clean = text.gsub(/\b(401|403)\s?\(?[kb]\)?/i, " ").gsub(/\b(19|20)\d\d\b(?!\s?(dollars|usd|美元|刀|块|元))/i, " ")
      match = clean.match(MONEY) or return nil
      digits, cents, unit = match.captures.each_slice(3).find { |slice| slice[0] }
      value = BigDecimal("#{digits.delete(",")}.#{cents || 0}")
      value *= {"k" => 1000, "千" => 1000, "万" => 10_000, "萬" => 10_000}.fetch(unit.to_s.downcase, 1)
      value.positive? ? value : nil
    end

    # ---- answers ------------------------------------------------------------------------------------------

    def answer_for(intent, text, ai_consent:)
      kind = if text.match?(MISSING) then "missing"
      elsif intent == "explain_calculation" then "calculation"
      elsif intent == "explain_obligations" then "obligations"
      elsif intent == "identify_deductions" then "deductions"
      elsif %w[review_documents prepare_records].include?(intent) then "readiness"
      elsif intent == "navigate_advisor" then "advisor"
      elsif intent == "navigate_filing" then "filing"
      elsif text.match?(PAYMENTS) then "payments"
      else "estimate"
      end
      result = send("#{kind}_answer")
      result["topic"] = kind
      explain_with_ai(result, text) if ai_consent && %w[deductions calculation estimate readiness].include?(kind)
      result
    end

    def answer(text, lines: [], missing: nil, sources: nil, links: [])
      {"text" => text, "lines" => lines, "missing" => missing || assessment["missing"].map { |key| fact_label(key) },
       "sources" => sources || Array(assessment["sources"]).map { |src| src.slice("title", "url") },
       "status" => assessment["status"], "tax_year" => @tax_year, "links" => links, "disclaimer" => I18n.t("billie.tax.common.disclaimer")}
    end

    def amount(value) = value.nil? ? I18n.t("billie.tax.common.unknown") : format_money(value)

    def format_money(value)
      code = assessment["currency"] || currency
      return value.to_s unless code
      ActiveSupport::NumberHelper.number_to_currency(BigDecimal(value.to_s), unit: "#{code} ", precision: 2, format: "%u%n")
    end

    def estimate_answer
      a = assessment
      pos = a["position"] || {}
      case a["status"]
      when "unsupported"
        authority = a["authority"]
        answer(t("estimate.unsupported", jurisdiction: jurisdiction_name), lines: [],
          links: authority ? [{"label" => authority["authority"].presence || authority["name"], "url" => authority["authority_url"]}] : [])
      when "incomplete"
        answer(t("estimate.incomplete", year: @tax_year), links: [link("tax_profile")])
      else
        lines = [line("total_tax", amount(a.dig("results", "total_tax"))), line("paid", amount(paid_total(pos))),
                 line("remaining", amount(pos["remaining"])), line("monthly_reserve", amount(pos["monthly_reserve"]))]
        lines << line("marginal_rate", percent(a.dig("results", "marginal_rate"))) if a.dig("results", "marginal_rate")
        key = (a["status"] == "conditional") ? "estimate.conditional" : "estimate.estimate"
        answer(t(key, year: @tax_year, total: amount(a.dig("results", "total_tax")), remaining: amount(pos["remaining"])), lines: lines, links: [link("tax_planning")])
      end
    end

    def payments_answer
      pos = assessment["position"] || {}
      return estimate_answer unless %w[estimate conditional].include?(assessment["status"])
      answer(t("payments.text", paid: amount(paid_total(pos)), remaining: amount(pos["remaining"]), reserve: amount(pos["monthly_reserve"])),
        lines: [line("paid", amount(pos["paid"])), line("withholding", amount(pos["withholding"])), line("remaining", amount(pos["remaining"])),
                line("monthly_reserve", amount(pos["monthly_reserve"]))], links: [link("tax_overview", tab: "payments")])
    end

    def calculation_answer
      a = assessment
      return estimate_answer if a["steps"].blank?
      lines = a["steps"].map { |step| {"label" => I18n.t("billie.tax.steps.#{step["code"]}", default: step["code"].humanize), "value" => format_money(step["amount"]), "url" => step["source_url"]}.compact }
      assumptions = a["assumptions"].map { |key| I18n.t("billie.tax.assumptions.#{key}", default: key) }
      answer(t("calculation.text", pack: a.dig("rule_pack", "id").to_s, assumptions: assumptions.first(3).join("; ")), lines: lines, links: [link("tax_planning")])
    end

    def obligations_answer
      est = assessment.dig("position", "estimated_payments") || {}
      lines = Array(est["upcoming"]).first(4).map { |date| line("installment", "#{I18n.l(Date.iso8601(date))} · #{amount(est["per_installment"])}") }
      workspace.obligations.select { |row| row["subject_id"] == @subject_id && row["tax_year"].to_i == @tax_year && row["status"] == "open" }.first(6).each do |row|
        lines << {"label" => row["title"], "value" => I18n.l(Date.iso8601(row["due_on"]))}
      end
      text = if est["required"] then t("obligations.required", count: Array(est["upcoming"]).size)
      elsif est.key?("required") then t("obligations.not_required")
      else t("obligations.unknown")
      end
      answer(text, lines: lines, links: [link("tax_overview", tab: "obligations")])
    end

    def missing_answer
      questions = Questions.next_for(profile, limit: 6).map { |question| fact_label(question.key) }
      missing = (assessment["missing"].map { |key| fact_label(key) } + questions).uniq
      text = missing.empty? ? t("missing.none") : t("missing.text", count: missing.size)
      answer(text, lines: missing.map { |label| {"label" => label, "value" => I18n.t("billie.tax.common.unknown")} }, missing: missing, links: [link("tax_profile")])
    end

    def deductions_answer
      list = Planning.opportunities(profile, summary, assessment)
      lines = list.map do |item|
        {"label" => I18n.t("billie.tax.opportunities.#{item["code"]}.title", default: item["code"].humanize),
         "value" => I18n.t("billie.tax.opportunities.kinds.#{item["kind"]}", default: item["kind"]), "url" => item["source_url"]}.compact
      end
      answer(list.empty? ? t("deductions.none") : t("deductions.text", count: list.size), lines: lines, links: [link("tax_planning", tab: "opportunities")])
    end

    def readiness_answer
      checklist = Readiness.checklist(profile, summary, assessment)
      open = checklist["items"].reject { |item| %w[ok not_applicable].include?(item["status"]) }
      lines = open.map { |item| {"label" => I18n.t("billie.tax.readiness.items.#{item["code"]}", count: item["count"].to_i, default: item["code"].to_s.humanize), "value" => I18n.t("billie.tax.status.#{item["status"]}", default: item["status"])} }
      answer(t("readiness.text", score: checklist["score"]), lines: lines, links: [link("tax_preparation", tab: "review")])
    end

    def advisor_answer
      count = Advisor.contacts(workspace, @subject_id).length
      answer(t("advisor.text", count: count), lines: [], links: [link("tax_advisor")])
    end

    def filing_answer
      checklist = Readiness.checklist(profile, summary, assessment)
      current = Filing.current(workspace, @subject_id, @tax_year)
      lines = [{"label" => I18n.t("billie.tax.readiness.title"), "value" => I18n.t("billie.tax.readiness.score", score: checklist["score"])}]
      lines << {"label" => I18n.t("billie.tax.filing.status_label"), "value" => I18n.t("billie.tax.filing.statuses.#{current["status"]}")} if current
      answer(t("filing.text", score: checklist["score"]), lines: lines, links: [link("tax_filing")])
    end

    def scenario_answer(comparison)
      if comparison["status"] == "not_calculated"
        return answer(t("scenario.not_calculated"), lines: [line("cash_effect", format_money(comparison["cash_effect"]))])
      end
      answer(t("scenario.text", delta: format_money(comparison["tax_delta"]), after_tax: format_money(comparison["after_tax_effect"])),
        lines: [line("tax_before", format_money(comparison["tax_before"])), line("tax_after", format_money(comparison["tax_after"])),
                line("tax_change", format_money(comparison["tax_delta"])), line("after_tax_effect", format_money(comparison["after_tax_effect"]))],
        links: [link("tax_planning", tab: "scenarios")]).merge("assumptions" => comparison["assumptions"].map { |key| I18n.t("billie.tax.assumptions.#{key}", default: key) })
    end

    def explain_with_ai(result, text)
      explanation = Language::AiAnswerer.new(user: @user, question: text, context: ai_context(result)).call
      result.merge!("explanation" => explanation[:text], "ai_provider" => explanation[:provider])
    rescue Language::AiAnswerer::Unavailable => error
      result["ai_note"] = error.message
    end

    # Only what the deterministic answer already shows: no records, names, documents or identifiers.
    def ai_context(result)
      {"tax_year" => @tax_year, "jurisdiction" => profile.jurisdiction, "status" => assessment["status"], "classifications" => profile.classifications,
       "answer" => result["text"], "lines" => result["lines"].map { |row| "#{row["label"]}: #{row["value"]}" }, "missing" => result["missing"],
       "calculated" => assessment["rule_pack"] ? "US federal income tax and self-employment tax only" : "nothing"}
    end

    # ---- helpers ------------------------------------------------------------------------------------------

    def t(key, **options) = I18n.t("billie.tax.assistant.#{key}", **options)

    def line(key, value) = {"label" => t("lines.#{key}"), "value" => value}

    def link(page, **params)
      {"label" => I18n.t("billie.modules.names.#{page}"), "page" => page, "tab" => params[:tab]}.compact
    end

    def paid_total(pos)
      return nil unless pos["paid"]
      Money.to_s(BigDecimal(pos["paid"]) + BigDecimal(pos["withholding"] || "0"))
    end

    def percent(rate) = "#{(BigDecimal(rate.to_s) * 100).round(1).to_s("F").delete_suffix(".0")}%"

    def jurisdiction_name = Knowledge.jurisdiction(profile.jurisdiction.to_s)&.fetch("name", nil) || profile.jurisdiction.to_s

    def fact_label(key) = I18n.t("billie.tax.facts.#{key.to_s.tr(".", "_")}.label", default: key.to_s)

    def fact_display(key, value)
      return I18n.t("billie.tax.common.unknown") if value.nil?
      case Knowledge.fact(key)&.fetch("type")
      when "boolean" then I18n.t(value ? "billie.tax.common.yes" : "billie.tax.common.no")
      when "enum" then I18n.t("billie.tax.values.#{value}", default: value.to_s.humanize)
      when "jurisdiction" then Knowledge.jurisdiction(value.to_s)&.fetch("name", nil) || value.to_s
      else value.to_s
      end
    end

    def input_type(definition)
      case definition&.fetch("type")
      when "boolean" then "boolean"
      when "enum", "jurisdiction" then "enum"
      when "money" then "decimal"
      when "integer" then "integer"
      else "text"
      end
    end

    def options_for(definition)
      case definition&.fetch("type")
      when "enum" then definition["values"].map { |value| {"value" => value, "label" => I18n.t("billie.tax.values.#{value}", default: value.humanize)} }
      when "jurisdiction" then Knowledge.jurisdictions.filter_map { |row| {"value" => row["code"], "label" => row["name"]} unless row["code"] == "OTHER" || row["code"].include?("-") }
      end
    end

    def class_options = TransactionMapping::CLASSES.keys.map { |key| {"value" => key, "label" => I18n.t("billie.tax.classes.#{key}", default: key.humanize)} }
  end
end
