module Finance
  # The global "Ask Billie" assistant: the floating panel on every signed-in finance page
  # (docs/architecture/ask-billie-global.md). It adds no AI infrastructure of its own:
  #
  # - With the person's account-level financial-data permission (Finance::AskBilliePermission, decided once and
  #   changed in Settings › Privacy & Permissions › Ask Billie), questions run through Finance::AskBillie, i.e.
  #   Ai::Agent with BillieWeather Financial Tools (read tools compute the numbers; only read tools are offered).
  # - Without it (denied or not configured), questions run as a general conversation through Ai::Gateway
  #   (task "chat") with only product navigation context and no financial tools.
  # The server chooses the mode for every request; nothing the client sends can turn financial data on.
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

    # A standard feature on every environment and client. BILLIE_FEATURE_ASK_BILLIE_GLOBAL=0 is the operator's
    # kill switch (no launcher, endpoints 404). Whether it can answer is a separate question: see #availability.
    def self.enabled?
      ENV[FLAG] != "0"
    end

    # Runs the block as Ask Billie, so Ai::Policy applies Ask Billie's own consent and Ai::Tools its permission.
    def self.scope(&) = Ai::Current.set(purpose: :ask_billie, &)

    def self.visible_to?(user)
      enabled? && user.present? && !(user.respond_to?(:demo?) && user.demo?)
    end

    GENERAL_INSTRUCTIONS = Ai::InstructionRegistry.active("general_answer").text

    RECEIVABLES_INSTRUCTIONS = Ai::InstructionRegistry.active("receivables_guidance").text

    Answer = Data.define(:answer, :provider, :financial_context, :proposals, :sources, :monthly_summary, :usage, :notices, :disclaimer, :context, :messages, :layout, :response)

    # Why Ask Billie cannot answer, most actionable first. nil when it can.
    REASONS = %w[service_unavailable ai_disabled permission_required limit_reached unavailable].freeze

    def initialize(user)
      @user = user
    end

    # Whether this answer would use the person's financial records: the account permission, and a
    # tool-capable route. Decided on the server for every request.
    def financial_access?
      AskBilliePermission.allowed?(@user) && self.class.scope { Ai::Router.available?(@user, Ai::Tasks::AGENT, tools: true) }
    end

    # {available:, reason:, provider:, target:} for the panel and the apps. Reasons map to localized,
    # actionable texts (billie.ask_billie_global.reasons.*).
    def availability
      self.class.scope do
        target = Ai::Router.first_allowed(@user, Ai::Tasks::CONVERSATION)
        next {available: true, reason: nil, provider: target.name, target: target} if target
        {available: false, reason: unavailable_reason, provider: nil, target: nil}
      end
    end

    # The route the apps pin their conversation to: the tool-capable route with the permission, else chat.
    def app_target
      self.class.scope do
        (Ai::Router.first_allowed(@user, Ai::Tasks::AGENT, tools: true) if AskBilliePermission.allowed?(@user)) ||
          Ai::Router.first_allowed(@user, Ai::Tasks::CONVERSATION)
      end
    end

    def jurisdiction
      profile = Profile.find_by(user_id: @user.id)
      country = profile&.tax_country.presence
      # A usage region is a country code, except the "global citizen" and "other" choices.
      country ||= @user.usage_region if UsageRegion::STANDARD_CODES.include?(@user.usage_region)
      {country: country, taxpayer_type: profile&.tax_profile.presence}
    end

    # question: the new question (String). page/record_id: from the browser, resolved on the server.
    # The mode comes from the account permission (#financial_access?), never from the client.
    # With a block, yields answer text as it becomes available (streamed in general mode; in one piece
    # once the tool-using agent has finished).
    # request_id: optional client UUID for this attempt. A retry with the same id returns the turn already stored
    # for it, without asking the provider or running a tool again (no duplicate turn, charge or proposal).
    # book_key: the conversation's book (Finance::ConversationHistory); nil is the website ledger's conversation.
    def ask(question:, page: nil, record_id: nil, request_id: nil, book_key: nil, &on_delta)
      self.class.scope { ask_scoped(question: question, page: page, record_id: record_id, request_id: request_id, book_key: book_key, &on_delta) }
    end

    # General answer for the apps' conversation (ClientApi::V1::AiController#ask) when financial access is off.
    # The apps keep their own short history; only its text is used, and no financial tool or record is.
    #
    # The app's history is client data, so the server does not take its word that an earlier answer was general:
    # an assistant turn is kept only with the turn_token this server signed for that exact answer in general mode
    # (#general_turn_token). Answers produced with financial data never get one, so after the permission is denied
    # or revoked they are dropped even if an app sends them back. The person's own questions are kept.
    def answer_general(messages, &on_delta)
      conversation = Array(messages).filter_map do |message|
        next unless message.respond_to?(:[])
        role, content = message["role"], message["content"]
        next unless %w[user assistant].include?(role) && content.is_a?(String) && content.strip.present?
        next if role == "assistant" && !general_turn?(content, message["turn_token"])
        {role: role, content: content.strip}
      end.last(InsightChat::MAX_TURNS).drop_while { |message| message[:role] != "user" }
      raise InvalidQuestion, I18n.t("billie.insight_chat.errors.invalid_question") unless conversation.last&.fetch(:role) == "user"
      validate!(conversation.last[:content])
      result = self.class.scope { general(conversation, AskBilliePageContext.new(user: @user, page: "other"), &on_delta) }
      result.merge(sources: [], proposals: [], notices: [], turn_token: general_turn_token(result[:answer]))
    end

    # Signs one general-mode answer for this person, so the app may send it back as context.
    def general_turn_token(answer)
      OpenSSL::HMAC.hexdigest("SHA256", self.class.turn_key, [@user.id, "general", answer.to_s.strip].to_json)
    end

    def general_turn?(content, token)
      token.is_a?(String) && token.length == 64 && ActiveSupport::SecurityUtils.secure_compare(general_turn_token(content), token)
    end

    def self.turn_key = Rails.application.key_generator.generate_key("ask-billie/general-turn/v1", 32)

    private def ask_scoped(question:, page:, record_id:, request_id: nil, book_key: nil, &on_delta)
      question = validate!(question)
      turns = ConversationHistory.scope(@user, book_key)
      if (stored = turns.for_request(request_id))
        asked = turns.where(role: "user").where(id: ...stored.id).order(:id).last
        return replay(stored, asked, &on_delta) if asked&.content == question
        request_id = nil # the id was reused for another question: answer it as a new request
      end
      # One attempt per request id at a time: a double submit or an impatient retry while the first attempt is still
      # with the provider must not run (and bill) the same question twice or store the turn twice. The marker is
      # shared between processes (Rails.cache) and removed when the attempt ends; the retry then replays the stored turn.
      in_flight = in_flight_key(request_id, book_key)
      claimed = in_flight ? claim_in_flight(in_flight) : nil
      raise Ai::Error, :rate_limited if claimed == :busy
      # The first attempt may have stored its turn and released the marker between the replay check above and this
      # claim: look again, now that no other attempt can be storing it.
      if claimed == :claimed && (stored = turns.for_request(request_id))
        asked = turns.where(role: "user").where(id: ...stored.id).order(:id).last
        return replay(stored, asked, &on_delta) if asked&.content == question
        request_id = nil
      end
      product_help = ResponsePreference.requested(question) || AskBillieGuide.product_question?(question)
      financial_context = !product_help && financial_access?
      context = AskBilliePageContext.new(user: @user, page: page, record_id: record_id)
      scope = turns
      scope = scope.where(financial_context: false) unless financial_context == true
      history = (product_help ? [] : scope.recent(AssistantMessage::HISTORY - 1)).map { |message| {role: message.role, content: message.content} }
      conversation = history + [{role: "user", content: question}]
      tax = tax_question?(question, context.page)

      result = if financial_context == true
        with_financial_data(conversation, context, tax, &on_delta)
      else
        general(conversation, context, &on_delta)
      end

      disclaimer = ({"kind" => (financial_context == true) ? "tax" : "tax_general", "jurisdiction" => ((financial_context == true) ? jurisdiction[:country] : nil)} if tax)
      artifact = BillieResponse.artifact(result, financial_context: financial_context == true, disclaimer: disclaimer, request_id: request_id)
      stored = AssistantMessage.transaction do
        [turns.create!(role: "user", content: question, page: context.page, financial_context: financial_context == true),
          turns.create!(role: "assistant", content: result.fetch(:answer).first(AssistantMessage::MAX_LENGTH),
            page: context.page, financial_context: financial_context == true, provider: result[:provider].to_s.first(120), response_artifact: artifact)]
      end
      # The live answer is the stored turn, so the reopened history renders exactly what was streamed.
      Answer.new(layout: BillieResponse.layout(monthly_summary: result[:monthly_summary]), answer: stored.last.content, provider: result[:provider], financial_context: financial_context == true,
        proposals: result.fetch(:proposals, []), sources: result.fetch(:sources, []), monthly_summary: result[:monthly_summary],
        usage: result.fetch(:usage, {}), notices: result.fetch(:notices, []), disclaimer: (((financial_context == true) ? tax_disclaimer : I18n.t("billie.ask_billie_global.tax.general")) if tax),
        context: {page: context.page, label: context.label, record: financial_context == true && context.record?}, messages: stored.map(&:as_json),
        response: BillieResponse.present(artifact, user: @user, financial_access: financial_context == true, financial_context: financial_context == true))
    ensure
      Rails.cache.delete(in_flight) if claimed == :claimed
    end

    IN_FLIGHT_TTL = (Ai::Agent::WALL_CLOCK_BUDGET + 30).seconds

    private def in_flight_key(request_id, book_key)
      return nil unless request_id.to_s.match?(BillieResponse::UUID)
      "ask_billie/in_flight/#{@user.id}/#{Digest::SHA256.hexdigest(book_key.to_s).first(16)}/#{request_id.to_s.downcase}"
    end

    # :claimed (this attempt runs and owns the marker), :busy (another attempt holds it) or :unknown (the cache
    # could not answer: the attempt runs, because a cache outage must not stop Ask Billie).
    private def claim_in_flight(key)
      return :claimed if Rails.cache.write(key, true, unless_exist: true, expires_in: IN_FLIGHT_TTL)
      Rails.cache.exist?(key) ? :busy : :unknown
    end

    # A retried request: the stored turn, re-validated for the current access. No confirmation token is reissued.
    private def replay(stored, question, &on_delta)
      access = financial_access?
      on_delta&.call(stored.content)
      wire = stored.history_json(financial_access: access)
      Answer.new(layout: wire[:layout], answer: stored.content, provider: stored.provider, financial_context: stored.financial_context,
        proposals: [], sources: [], monthly_summary: wire[:monthly_summary], usage: {}, notices: [], disclaimer: nil,
        context: {page: stored.page, label: nil, record: false}, messages: [question, stored].compact.map(&:as_json), response: wire[:response])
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

    def unavailable_reason
      tier = Ai::Router.tier(Ai::Tasks::CONVERSATION)
      target = Ai::LayerConfig.target(tier) if Ai::CredentialRegistry.live_enabled?
      return "service_unavailable" unless target
      preference = Ai::Preference.for(@user)
      permission = Ai::Preference.for(DemoStudio::AiPermission.decider(@user))
      return "ai_disabled" unless permission.managed_ai_switch_on?
      return "permission_required" unless permission.managed_ai_allowed? || AskBilliePermission.configured?(@user)
      Ai::Policy.check!(@user, preference, target)
      "unavailable"
    rescue Ai::Error => error
      case error.code
      when :limit_reached, :rate_limited, :quota then "limit_reached"
      when :not_configured then "service_unavailable"
      else "unavailable"
      end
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
      AskBillie.new(@user).call(messages: conversation.map(&:stringify_keys), consent: true, read_only: true, context: context.to_h, instructions: extra, &on_delta)
    rescue AskBillie::InvalidQuestion => error
      raise InvalidQuestion, error.message
    end

    def general(conversation, context, &on_delta)
      if (local = ResponsePreference.respond(@user, conversation.last[:content]))
        on_delta&.call(local[:answer])
        return local
      end
      raise Ai::Error, :not_configured unless Ai::Router.available?(@user, Ai::Tasks::CONVERSATION)
      language = InsightGenerator.output_language(@user)
      instructions = [GENERAL_INSTRUCTIONS, ResponsePreference.guidance(@user), AskBillieGuide.instructions(page: context.label),
        "Reply in #{language} unless the person writes in another language; then reply in the person's language."].compact.join("\n")
      request = Ai::Request.new(task: Ai::Tasks::CONVERSATION, instructions: instructions, max_output_tokens: 1500, timeout: 45,
        messages: ConversationWindow.call(conversation))
      target = Ai::Router.first_allowed(@user, Ai::Tasks::CONVERSATION)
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
