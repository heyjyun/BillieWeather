module Finance
  # The global "Ask Billie" assistant: the floating panel on every signed-in finance page
  # (docs/architecture/ask-billie-global.md). It adds no AI infrastructure of its own:
  #
  # - With the person's financial-data permission (the panel's toggle, sent per request), questions run
  #   through Finance::AskBillie, i.e. Ai::Agent with BillieWeather Financial Tools (read tools compute
  #   the numbers; only read tools are offered).
  # - Without it, questions run as a general conversation through Ai::Gateway (task "chat")
  #   with only product navigation context and no financial tools.
  #
  # Both go through Ai::Gateway, so routing (S3 tier), consent preferences, plan entitlements,
  # monthly limits, rate limits, reservations and usage metering are the existing ones. The
  # conversation is rebuilt from the person's stored turns (Finance::AssistantMessage); the browser
  # only sends the new question. Nothing here logs prompt or answer text.
  class AskBillieGlobal
    FLAG = "BILLIE_FEATURE_ASK_BILLIE_GLOBAL"
    MAX_QUESTION_LENGTH = InsightChat::MAX_MESSAGE_LENGTH
    TAX_PATTERN = /tax|deduct|irs|hmrc|vat|gst|write.?off|impuesto|deduc|hacienda|税|控除|申告|세금|공제|扣除|報稅|报税/i

    class InvalidQuestion < StandardError; end

    # On in development and test; in production only with BILLIE_FEATURE_ASK_BILLIE_GLOBAL=1.
    # (The Development deployment on :3000 runs RAILS_ENV=development.)
    def self.enabled?
      Rails.env.development? || Rails.env.test? || ENV[FLAG] == "1"
    end

    def self.visible_to?(user)
      enabled? && user.present? && !(user.respond_to?(:demo?) && user.demo?)
    end

    GENERAL_INSTRUCTIONS = <<~TEXT.freeze
      Answer the question using general knowledge and product guidance. Financial record access is off.
      When the answer needs the person's records, explain what evidence is missing and how to turn on
      "Use my financial data". Never infer their balances, transactions, tax profile or jurisdiction.
      Give general tax education and ask for the jurisdiction and filing period when relevant.
      Answer concisely in plain text.
    TEXT

    RECEIVABLES_INSTRUCTIONS = <<~TEXT.freeze
      Receivables: use billie_receivables_risk for questions about invoices, customers paying, collection
      probability or bad-debt exposure. Its probabilities are uncalibrated estimates unless the tool's
      probability_label is "calibrated": always call them uncalibrated estimates and never present them as
      calibrated probabilities, guarantees or predictions of a specific customer's intent. When the status
      or a value is insufficient_data or null, say there is not enough payment history and give no number.
    TEXT

    Answer = Data.define(:answer, :provider, :financial_context, :proposals, :sources, :monthly_summary, :usage, :notices, :disclaimer, :context, :messages)

    def initialize(user)
      @user = user
    end

    def jurisdiction
      profile = Profile.find_by(user_id: @user.id)
      country = profile&.tax_country.presence
      # A usage region is a country code, except the "global citizen" and "other" choices.
      country ||= @user.usage_region if UsageRegion::STANDARD_CODES.include?(@user.usage_region)
      {country: country, taxpayer_type: profile&.tax_profile.presence}
    end

    # question: the new question (String). page/record_id: from the browser, resolved on the server.
    # financial_context: the person's per-request permission to use their financial data.
    # With a block, yields answer text as it becomes available (streamed in general mode; in one piece
    # once the tool-using agent has finished).
    def ask(question:, page: nil, record_id: nil, financial_context: false, &on_delta)
      question = validate!(question)
      context = AskBilliePageContext.new(user: @user, page: page, record_id: record_id)
      scope = @user.finance_assistant_messages
      scope = scope.where(financial_context: false) unless financial_context == true
      history = scope.recent(AssistantMessage::HISTORY - 1).map { |message| {role: message.role, content: message.content} }
      conversation = history + [{role: "user", content: question}]
      tax = tax_question?(question, context.page)

      result = if financial_context == true
        with_financial_data(conversation, context, tax, &on_delta)
      else
        general(conversation, context, &on_delta)
      end

      stored = AssistantMessage.transaction do
        [@user.finance_assistant_messages.create!(role: "user", content: question, page: context.page, financial_context: financial_context == true),
          @user.finance_assistant_messages.create!(role: "assistant", content: result.fetch(:answer).first(AssistantMessage::MAX_LENGTH),
            page: context.page, financial_context: financial_context == true, provider: result[:provider].to_s.first(120))]
      end
      Answer.new(answer: result.fetch(:answer), provider: result[:provider], financial_context: financial_context == true,
        proposals: result.fetch(:proposals, []), sources: result.fetch(:sources, []), monthly_summary: result[:monthly_summary],
        usage: result.fetch(:usage, {}), notices: result.fetch(:notices, []), disclaimer: (((financial_context == true) ? tax_disclaimer : I18n.t("billie.ask_billie_global.tax.general")) if tax),
        context: {page: context.page, label: context.label, record: financial_context == true && context.record?}, messages: stored.map(&:as_json))
    end

    # The same tax and receivables guidance for the apps' Ask Billie (ClientApi::V1::AiController#ask), which
    # already runs Finance::AskBillie read-only. Returns {instructions:, disclaimer:}; both nil when not needed.
    def app_guidance(question)
      tax = question.is_a?(String) && TAX_PATTERN.match?(question)
      instructions = [(tax_instructions if tax), (RECEIVABLES_INSTRUCTIONS if Ai::FinancialReads.receivables_available?)].compact.join("\n")
      {instructions: instructions.presence, disclaimer: (tax_disclaimer if tax)}
    end

    # Localized texts for notice keys from the tools (e.g. "receivables_uncalibrated"), for clients without the keys.
    def self.notice_texts(keys) = Array(keys).filter_map { |key| I18n.t("billie.ask_billie_global.notices.#{key}", default: nil) }

    def tax_disclaimer
      country = jurisdiction[:country]
      country ? I18n.t("billie.ask_billie_global.tax.disclaimer", jurisdiction: country) : I18n.t("billie.ask_billie_global.tax.disclaimer_unknown")
    end

    private

    def validate!(question)
      raise InvalidQuestion, I18n.t("billie.insight_chat.errors.invalid_question") unless question.is_a?(String)
      question = question.strip
      raise InvalidQuestion, I18n.t("billie.insight_chat.errors.invalid_question") if question.empty?
      raise InvalidQuestion, I18n.t("billie.insight_chat.errors.too_long", count: MAX_QUESTION_LENGTH) if question.length > MAX_QUESTION_LENGTH
      # Account numbers and credentials never reach a provider; the turn is refused as a whole.
      raise InvalidQuestion, I18n.t("billie.ask_billie_global.errors.sensitive") if ProviderPrivacy.sensitive?(question)
      question
    end

    def tax_question?(question, page) = page == "tax_preparation" || TAX_PATTERN.match?(question)

    def tax_instructions
      place = jurisdiction
      if place[:country]
        "Tax questions: assume the jurisdiction #{place[:country]} (from the person's BillieWeather profile" \
          "#{", taxpayer type #{place[:taxpayer_type]}" if place[:taxpayer_type]}) and name it in the answer. You may describe in " \
          "general terms which kinds of expenses are commonly deductible there, labelled as general information, " \
          "but never conclude that a specific entry is deductible. Do not state tax rates, thresholds or deadlines " \
          "unless you are certain they are current for that jurisdiction; otherwise say you do not know rather than " \
          "invent them. This is not professional tax advice: suggest a qualified tax professional for decisions."
      else
        "Tax questions: the person's tax jurisdiction is unknown. Ask which country or region applies before giving " \
          "jurisdiction-specific information, never invent tax rates or rules, and say this is not professional tax advice."
      end
    end

    def with_financial_data(conversation, context, tax, &on_delta)
      extra = [(tax_instructions if tax), (RECEIVABLES_INSTRUCTIONS if Ai::FinancialReads.receivables_available?),
        AskBillieGuide.instructions(page: context.label)].compact.join("\n")
      # AskBillie reads string keys (the shape the browser used to send).
      result = AskBillie.new(@user).call(messages: conversation.map(&:stringify_keys), consent: true, read_only: true, context: context.to_h, instructions: extra)
      on_delta&.call(result[:answer])
      result
    rescue AskBillie::InvalidQuestion => error
      raise InvalidQuestion, error.message
    end

    def general(conversation, context, &on_delta)
      raise Ai::Error, :not_configured unless Ai::Router.available?(@user, Ai::Tasks::CHAT)
      language = InsightGenerator.output_language(@user)
      instructions = [GENERAL_INSTRUCTIONS, AskBillieGuide.instructions(page: context.label),
        "Reply in #{language} unless the person writes in another language; then reply in the person's language."].compact.join("\n")
      request = Ai::Request.new(task: Ai::Tasks::CHAT, instructions: instructions, max_output_tokens: 1500, timeout: 45,
        messages: conversation.map { |message| message.merge(content: message[:content].first(InsightChat::MAX_ANSWER_LENGTH)) })
      target = Ai::Router.first_allowed(@user, Ai::Tasks::CHAT)
      streaming = on_delta && target&.definition&.streaming
      result = if streaming
        Ai::Gateway.complete(user: @user, request: request) { |delta| on_delta.call(delta) }
      else
        Ai::Gateway.complete(user: @user, request: request).tap { |response| on_delta&.call(response.text.strip) }
      end
      answer = result.text.strip
      raise Ai::Error, :invalid_result if answer.blank?
      {answer: answer.first(InsightChat::MAX_ANSWER_LENGTH), provider: result.provider_name, usage: {requests: result.usage_event_ids.size}}
    end
  end
end
