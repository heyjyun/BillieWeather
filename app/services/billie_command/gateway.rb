require "securerandom"
require "openssl"

module BillieCommand
  # The command pipeline (docs/architecture/billie-command.md §Execution pipeline). One instance per
  # HTTP request, for the signed-in person only: identity and tenant come from the controller, never
  # from the body. Every stage emits a real event (Observability::EventStream); nothing is simulated.
  #
  #   interpret(body)            request → route (System 1 client plan, else System 2) → validate →
  #                              resolve → risk → read: run / mutation: clarification or confirmation
  #   clarify(id, answers)       fills only the fields that were asked, then continues
  #   confirm(id, token, ack, edits:)  re-validates under row locks, refuses a changed plan (stale_preview),
  #                              applies the person's preview edits (billie-actions/1, no model call) and
  #                              executes the FINAL edited plan's mutation steps in ONE database transaction, then reads
  #
  # Routing starts with the unified Intent Router (Intelligence::IntentRouter, docs/architecture/nl-intelligence-engine.md):
  # ANSWER / ACTION / HYBRID / CLARIFICATION. An account description becomes account.create_batch; a HYBRID request is
  # composed clause by clause (answers run at once, changes wait for confirmation); everything else continues to the
  # client plan, System 1 and System 2 as before.
  #   cancel(id) / undo(token) / show(id)
  class Gateway
    CONFIRMATION_TTL = 10.minutes
    UNDO_TTL = 10.minutes
    TOKEN = /\A[A-Za-z0-9_-]{20,100}\z/

    class Stop < StandardError; end

    # What Ai adapters accept as `cancel:` (an object answering #cancelled?), built from a callable.
    Cancellation = Data.define(:check) do
      def cancelled? = check.call ? true : false
    end

    attr_reader :events

    # system_one: a SystemOne::Parser factory (->(user, context) { parser }), :default, or nil to skip System 1.
    # origin: "agent" when an AI agent hands over the words (Ai::CommandTools' free-text tool); set by server code
    #   only, never from a request body. It is stored on the request, so the confirmation can re-check the agent
    #   read-only switch and handlers apply their agent safeguards whichever layer understood the text.
    # agent_scope: registry ids of the changes this agent may propose (a skill's writes); a plan with any other
    #   change is refused before a preview exists. nil = no narrowing.
    def initialize(user:, urls:, emit: nil, interpreter: nil, system_one: :default, now: Time.current, origin: nil, agent_scope: nil)
      @user = user
      @urls = urls
      @now = now
      @origin = (origin.to_s == "agent") ? "agent" : nil
      @agent_scope = agent_scope&.map(&:to_s)&.to_set
      @events = Observability::EventStream.new(&emit)
      @interpreter_factory = interpreter
      @system_one_factory = system_one
    end

    # ---------------------------------------------------------------- interpret

    def interpret(body, cancel: nil)
      handle(Protocol.parse_request(body), cancel)
    rescue Protocol::Invalid => error
      @events.emit("command.failed", status: "rejected", params: {code: error.code, committed: false})
      nil
    end

    # ---------------------------------------------------------------- propose (agents)

    # An AI agent's tool call (Ask Billie, contextual assistants) as structured registry steps — the same shape System 2
    # produces — through the same pipeline as a typed command: allowlist and parameter validation (Execution::Validator),
    # the person's own records only, the handler's prepare, and a preview the PERSON confirms (an agent never can). The
    # resulting execution is confirmed, audited and undone exactly like one from the command bar. `label` names the
    # source for the request log ("ask_billie:budget.create"); no model text is stored as the command.
    def propose(steps, label:, request_id: SecureRandom.uuid, locale: nil, current_page: "ask_billie", conversation_id: nil)
      plan = Protocol.sanitize_plan({"kind" => "plan", "steps" => steps})
      request = Protocol::Request.new(request_id: request_id, input: label.to_s.first(80), normalized: label.to_s.first(80), locale: locale, client: "web",
        current_page: current_page, client_plan: nil, conversation_id: conversation_id.to_s.match?(Protocol::UUID) ? conversation_id.to_s.downcase : nil)
      @forced_plan = plan
      @origin = "agent"
      handle(request, nil)
    rescue Protocol::Invalid => error
      @events.emit("command.failed", status: "rejected", params: {code: error.code, committed: false})
      nil
    end

    def handle(request, cancel)
      started = clock
      @events.bind(request_id: request.request_id)
      record, created = Observability::RequestLogger.start(@user, request, now: @now, origin: @origin)
      unless created
        # The same id with different words is not a retry: refuse it rather than report another command's state.
        unless Observability::RequestLogger.same_input?(record, request)
          @events.emit("command.failed", status: "rejected", params: {code: "request_id_reused"}, payload: {committed: false})
          return nil
        end
        return recover(record)
      end
      @record = record
      @events.emit("command.received", status: "received")
      @context = ContextBuilder.new(@user).build(locale: request.locale, current_page: request.current_page, now: @now)
      @conversation = Conversation::Store.new(@user, request.conversation_id, now: @now)
      @turn = {}
      @shadow_text = request.normalized
      plan = route(request, cancel)
      @learning = Learning::SampleCollector.sanitize(@user, request.normalized) if plan && plan["kind"] == "plan" && !@forced_plan
      return finish_request(started) unless plan
      intents = plan["steps"].map { |step| step["intent"] }
      # An agent limited to a skill may only propose that skill's changes, also through its own words (finding F-1).
      if @agent_scope && plan["kind"] == "plan" && (intents.select { |id| Registry.fetch(id)&.mutation? } - @agent_scope.to_a).any?
        @record.update!(intent: intents.first, intents: intents, command_type: plan_type(plan))
        fail!("outside_agent_scope", status: "rejected", committed: false)
        return finish_request(started)
      end
      @record.update!(intent: intents.first, intents: intents, command_type: plan_type(plan), parse_ms: elapsed(started), status: "interpreted")
      @events.emit("intent.resolved", status: "interpreted", params: {intents: intents, route: @record.route, kind: @intent&.kind}.compact)
      case plan["kind"]
      when "unsupported"
        fail!("unsupported", status: "unsupported", params: {reason: plan["reason"]}.compact)
      when "clarification"
        @record.update!(status: "clarification", validation_outcome: "clarification")
        @events.emit("command.clarification_required", status: "clarification", params: {question: plan["question"]}.compact, payload: {fields: []})
      else
        process(plan["steps"])
      end
      record_turn
      finish_request(started)
    end

    # ---------------------------------------------------------------- clarify

    def clarify(execution_id, answers)
      started = clock
      execution = find_execution(execution_id)
      return recover_execution(execution) unless execution.status == "awaiting_clarification"
      attach(execution)
      asked = Array(execution.preview["clarifications"]).map { |c| c["field"] }
      answers = answers.is_a?(Hash) ? answers.slice(*asked) : {}
      fail!("clarification_invalid", execution: execution) and return if answers.empty?
      steps = execution.plan["steps"].deep_dup
      answers.each { |field, value| apply_answer(steps, execution.plan["focus"].to_i, field.to_s, value) }
      learn_from_answers(steps[execution.plan["focus"].to_i], answers)
      Learning::SampleCollector.record_stashed(request: @record, execution: execution, outcome: :correction)
      @record.update!(corrected: true)
      process(steps, execution: execution)
      finish_request(started)
    end

    # ---------------------------------------------------------------- confirm

    def confirm(execution_id, token, acknowledged: false, edits: nil)
      started = clock
      committed = false
      execution = find_execution(execution_id)
      attach(execution)
      outcome = nil
      CommandExecution.transaction do
        execution.lock!
        if %w[committed completed undone].include?(execution.status)
          outcome = :replay
          next
        end
        raise Stop, "not_awaiting_confirmation" unless execution.status == "awaiting_confirmation"
        if execution.expires_at < @now
          execution.update!(status: "expired")
          raise Stop, "confirmation_expired"
        end
        raise Stop, "confirmation_invalid" unless token.is_a?(String) && TOKEN.match?(token) && digest_matches?(execution.confirmation_digest, token)
        if execution.preview["confirmation"] == "explicit" && acknowledged != true
          raise Stop, "acknowledgement_required"
        end
        # A change an AI agent proposed (structured tool call or its free-text tool) is refused once the person has
        # made agents read-only since the preview. The preview itself is kept: nothing changed, and it becomes
        # confirmable again if the person turns the switch back off before it expires.
        raise Stop, "read_only" if agent_origin? && Ai::Preference.for(@user).agent_read_only?
        @events.emit("command.executing", status: "executing", execution_id: execution.id)
        steps = validated(execution.plan["steps"])
        mutations = steps.select { |step| step.command.mutation? }
        prepared = mutations.map { |step| [step, handler(step).prepare(step, lock: true)] }
        if prepared.any? { |_step, outcome_| outcome_.clarify? } || binding_digest(execution, prepared) != execution.plan_digest
          outcome = :stale
          reissue(execution, prepared)
          next
        end
        # What the person saw still holds; now apply their edits to the plan and execute the edited version.
        unless edits.nil?
          @feedback = edit_feedback(execution.plan["steps"], edits)
          edited_steps = apply_edits(execution.plan["steps"], edits)
          execution.update!(plan: execution.plan.merge("steps" => edited_steps, "edited" => true))
          steps = validated(edited_steps)
          prepared = steps.select { |step| step.command.mutation? }.map { |step| [step, handler(step).prepare(step, lock: true)] }
          raise Stop, "edits_invalid" if prepared.any? { |_step, outcome_| outcome_.clarify? }
          execution.update!(plan_digest: binding_digest(execution, prepared))
        end
        results = prepared.map { |step, preview| [step, handler(step).execute(preview)] }
        undo_token = SecureRandom.urlsafe_base64(32) if results.all? { |step, result| step.command.undo == "reversible" && result.undo }
        execution.update!(status: "committed", committed_at: @now,
          result: {"cards" => results.map { |_step, result| result.card }},
          undo_payload: undo_token && {"steps" => results.map { |step, result| {"intent" => step.command.id, "payload" => result.undo} }},
          undo_token_digest: undo_token && digest(undo_token), undo_expires_at: undo_token && @now + UNDO_TTL)
        @undo = undo_token && {token: undo_token, expires_at: (@now + UNDO_TTL).iso8601}
        outcome = :committed
      end
      case outcome
      when :replay then return recover_execution(execution.reload, replayed: true)
      when :stale
        @record.update!(confirmation_outcome: "stale")
        return finish_request(started)
      end
      # ---- after the COMMIT. The change is saved; nothing below may report it as failed or not committed, or a
      # retry would repeat an authorized financial change. A follow-up read or a bookkeeping write that fails is
      # logged and skipped, and the person is told what was committed.
      committed = true
      @events.emit("command.committed", status: "committed", execution_id: execution.id)
      cards = execution.result["cards"]
      begin
        @record.update!(confirmation_outcome: "confirmed")
        cards += post_commit_reads(execution)
        execution.update!(status: "completed", result: execution.result.merge("cards" => cards))
        @record.update!(status: "completed", execution_outcome: "committed", error_code: nil, execution_ms: elapsed(started))
      rescue StandardError => error
        # Any error here (a database error, a bug in a read handler) comes after the commit: never a failure report.
        Rails.logger.warn("[billie_command] post-commit bookkeeping failed for user #{@user.id}: #{error.class}")
        settle_committed_records(execution)
      end
      @events.emit("command.completed", status: "completed", execution_id: execution.id, payload: {cards: cards, undo: @undo, committed: true})
      begin
        Learning::SampleCollector.record_stashed(request: @record, execution: execution, outcome: :confirmed)
        Learning::SampleCollector.record_stashed(request: @record, execution: execution, outcome: :correction, feedback: @feedback) if @feedback
      rescue StandardError => error
        Rails.logger.warn("[billie_command] learning sample not recorded: #{error.class}")
      end
      finish_request(started)
    rescue Stop => stop
      return nil if committed # never raised after the commit today; guarded so it can never report one as failed
      fail!(stop.message, execution: execution, committed: false)
    rescue Handlers::Base::Refused => refused
      return nil if committed
      execution&.update!(status: "failed") if execution&.persisted? && execution.status == "awaiting_confirmation"
      fail!(refused.code, execution: execution, committed: false)
    rescue ActiveRecord::RecordNotFound
      return nil if committed
      fail!("not_found", committed: false)
    rescue ActiveRecord::ActiveRecordError => error
      # After the commit only timing bookkeeping can still raise; a committed change is never downgraded to "failed".
      return nil if committed
      Rails.logger.warn("[billie_command] confirm failed for user #{@user.id}: #{error.class}")
      # The transaction rolled back, so the stored status is still the truth: read it instead of assuming.
      state = begin
        execution&.reload&.status
      rescue ActiveRecord::ActiveRecordError
        nil
      end
      return recover_execution(execution, replayed: true) if %w[committed completed undone].include?(state)
      begin
        execution.update!(status: "failed") if state == "awaiting_confirmation"
      rescue ActiveRecord::ActiveRecordError
        nil
      end
      # state nil: the database could not be asked, so whether anything was saved is unknown (committed: nil).
      fail!("execution_error", execution: execution, committed: state.nil? ? nil : false)
    end

    # ---------------------------------------------------------------- cancel / undo / show

    def cancel(execution_id)
      execution = find_execution(execution_id)
      attach(execution)
      CommandExecution.transaction do
        execution.lock!
        if %w[awaiting_clarification awaiting_confirmation].include?(execution.status)
          execution.update!(status: "cancelled")
          @record.update!(status: "cancelled", confirmation_outcome: "cancelled")
          @events.emit("command.cancelled", status: "cancelled", execution_id: execution.id, payload: {committed: false})
          return
        end
      end
      # Too late to cancel: report what actually happened (and Undo, when it is still possible).
      recover_execution(execution.reload)
    end

    def undo(token)
      raise Stop, "undo_unavailable" unless token.is_a?(String) && TOKEN.match?(token)
      execution = CommandExecution.owned_by(@user).find_by(undo_token_digest: digest(token))
      raise Stop, "undo_unavailable" unless execution
      attach(execution)
      CommandExecution.transaction do
        execution.lock!
        raise Stop, "undo_unavailable" if execution.undone_at || execution.undo_payload.nil?
        raise Stop, "undo_expired" if execution.undo_expires_at < @now
        @context = ContextBuilder.new(@user).build(locale: @record.locale, now: @now)
        execution.undo_payload["steps"].reverse_each do |entry|
          command = Registry.fetch(entry["intent"])
          handler_for(command).undo(entry["payload"])
        end
        execution.update!(status: "undone", undone_at: @now, undo_payload: nil)
        @record.update!(undone: true)
        Learning::SampleCollector.forget_execution(@user.id, execution.id)
      end
      @events.emit("command.undone", status: "undone", execution_id: execution.id, payload: {committed: true})
    rescue Handlers::Base::Conflict, Finance::SmartCommand::Rejection, Finance::Ledger::Invalid
      fail!("undo_conflict", execution: execution, committed: true)
    rescue Stop => stop
      fail!(stop.message, execution: execution, committed: nil)
    end

    def show(execution_id)
      execution = find_execution(execution_id)
      attach(execution)
      recover_execution(execution)
    end

    private

    # ---------------------------------------------------------------- routing

    # The Intelligent Router (Phase 6.7): the browser's own plan, then System 1 on the server, then System 2 only
    # when the local layers cannot understand the command. A negated or hypothetical action is answered locally.
    def route(request, cancel)
      if @forced_plan
        @record.update!(route: "agent", rule_id: request.normalized.first(80), rule_version: "agent/1")
        @events.emit("intent.resolving", status: "interpreting", params: {route: "agent"})
        return @forced_plan
      end
      if (followed = conversation_route(request))
        return (followed == :stopped) ? nil : followed
      end
      # Explicit "make a … report" requests open the Report Builder; checked before the intent router and
      # System One so their spending/income/navigation rules cannot answer them as ordinary queries.
      if (report = ReportRequest.plan(request.normalized))
        @record.update!(route: "system1_server", rule_id: ReportRequest::RULE_ID, rule_version: "report_request/1")
        @events.emit("intent.resolving", status: "interpreting", params: {route: "system1_server"})
        shadow(report, "system1_server")
        return report
      end
      if (routed = intelligence(request))
        return routed
      end
      if request.client_plan && (mapped = ClientPlan.map(request.client_plan, today: @context.today))
        plan, rule = mapped
        @record.update!(route: "system1_client", rule_id: rule.first(80), rule_version: ClientPlan::RULE_VERSION)
        @events.emit("intent.resolving", status: "interpreting", params: {route: "system1_client"})
        shadow(plan, "system1_client")
        return plan
      end
      local = system_one&.parse(request.normalized)
      if local && (local.plan? || local.no_action?)
        @record.update!(route: "system1_server", rule_id: (local.rule_key || "guard:#{local.reason}").first(80), rule_version: local.rule_version.to_s.first(16).presence)
        @events.emit("intent.resolving", status: "interpreting", params: {route: "system1_server"})
        shadow(local.plan, "system1_server")
        return local.plan
      end
      @record.update!(route: "system2")
      @events.emit("intent.resolving", status: "interpreting", params: {route: "system2"})
      result = interpreter.interpret(request.normalized, cancel: cancel)
      @record.update!(provider: result.provider, model: result.model.to_s.first(120), prompt_version: result.prompt_version, input_tokens: result.input_tokens,
        output_tokens: result.output_tokens, cost_micros: result.cost_micros, cost_kind: result.cost_kind, usage_event_ids: result.usage_event_ids, repair_attempted: result.repaired)
      # Defense in depth: whatever the interpreter returns is sanitized again here.
      plan = Protocol.sanitize_plan(result.plan)
      shadow(plan, "system2")
      Learning::SampleCollector.record(request: @record, text: request.normalized, plan: plan, outcome: :system2) if plan["kind"] == "plan"
      plan
    rescue Protocol::Invalid
      fail!("ai_invalid_result", status: "failed", committed: false)
      nil
    rescue Ai::Error => error
      code = case error.code
      when :consent_required, :blocked_by_policy then "ai_not_allowed"
      when :sensitive_content then "sensitive_content"
      when :not_configured, :unsupported then "ai_unavailable"
      when :invalid_result then "ai_invalid_result"
      else "ai_failed"
      end
      fail!(code, status: "failed", committed: false)
      nil
    end

    # ---------------------------------------------------------------- conversation (multi-turn Answer → Action)

    # A follow-up resolved from the conversation's structured state (Conversation::Resolver); nil when the request
    # stands on its own. A preview the follow-up edits is cancelled and replaced by the new one (never executed).
    def conversation_route(request)
      return nil unless @conversation.active?
      resolver = Conversation::Resolver.new(user: @user, context: @context, store: @conversation, describer: describer)
      result = resolver.resolve(request.normalized) or return nil
      # Editing a preview replaces it. Two requests racing to edit (or confirm) the same preview: the first wins under the
      # row lock; the other is refused rather than producing a second preview from a plan that no longer exists.
      if (superseded = result.supersedes)
        replaced = CommandExecution.transaction do
          superseded.lock!
          superseded.status == "awaiting_confirmation" && superseded.update!(status: "cancelled")
        end
        unless replaced
          fail!("preview_superseded", status: "rejected", execution: superseded)
          return :stopped
        end
      end
      @card_notes = result.notes
      @turn["kind"] = "FOLLOW_UP"
      @events.emit("intent.classified", status: "interpreting", params: {kind: "FOLLOW_UP", rule: result.rule, superseded: superseded&.id}.compact)
      @record.update!(route: "system1_server", rule_id: result.rule.first(80), rule_version: "conversation/1")
      @events.emit("intent.resolving", status: "interpreting", params: {route: "system1_server", kind: "FOLLOW_UP"})
      result.plan
    end

    def describer
      @describer ||= Intelligence::AccountDescription.new(book_currency: @context.base_currency, locale: @context.locale, today: @context.today.iso8601,
        type_names: Registry::ACCOUNT_TYPES.to_h { |type| [type, I18n.t("billie.ledger.account_types.#{type}", default: type.humanize)] })
    end

    # What a later follow-up may refer to: structured facts only (no text).
    def record_turn
      return unless @conversation&.active? && @record
      kind = @turn["kind"] || @intent&.kind || "OTHER"
      @conversation.record!(request: @record, kind: kind, facts: @turn.except("kind").merge("intent" => @record.intent).compact)
    end

    # ---------------------------------------------------------------- intent router (NL2Answer / NL2Action)

    # The router's plan when it can decide deterministically; nil continues with the existing route.
    def intelligence(request)
      entry = (request.current_page == "accounts") ? "accounts" : "command_bar"
      router = Intelligence::IntentRouter.new(entry: entry, book_currency: @context.base_currency, locale: @context.locale, today: @context.today.iso8601,
        type_names: Registry::ACCOUNT_TYPES.to_h { |type| [type, I18n.t("billie.ledger.account_types.#{type}", default: type.humanize)] })
      @intent = router.call(request.normalized)
      @events.emit("intent.classified", status: "interpreting", params: {kind: @intent.kind, operation: @intent.operation, confidence: @intent.confidence, reasons: @intent.reasons})
      plan = if @intent.operation == "account.create_batch" && @intent.action?
        account_batch_plan(router, request.normalized)
      elsif @intent.kind == "CLARIFICATION" && @intent.operation == "account.create_batch"
        # Remember what was described, so "添加" / "add them" in the next turn needs nothing repeated.
        operations, = router.describer.call(request.normalized)
        @turn["clarification"] = {"question" => "intent_create_or_query", "operations" => Intelligence::ActionLanguage.flatten(operations)}
        Protocol.sanitize_plan({"kind" => "clarification", "steps" => [], "question" => "intent_create_or_query"})
      elsif @intent.kind == "HYBRID"
        hybrid_plan
      elsif @intent.kind == "ANSWER" && @intent.reasons.include?("explicit_question")
        answer_plan(request.normalized)
      end
      return nil unless plan
      @record.update!(route: "system1_server", rule_id: "intent:#{@intent.kind.downcase}:#{@intent.operation || "composed"}".first(80), rule_version: Intelligence::ActionLanguage::LANGUAGE)
      @events.emit("intent.resolving", status: "interpreting", params: {route: "system1_server", kind: @intent.kind})
      shadow(plan, "system1_server")
      plan
    end

    # The described accounts as ONE editable account.create_batch step (after any answered question steps). An
    # operation that would duplicate an existing account starts deselected; the person may still choose it.
    def account_batch_plan(router, text)
      operations, = router.describer.call(text)
      return nil if operations.empty?
      existing = @user.finance_bank_accounts.flat_map { |a| [a.custom_name, a.name] }.compact.map(&:downcase).to_set
      operations.each do |op|
        next if op["entity"] == "payment_instrument" || !existing.include?(op.dig("fields", "name", "value").to_s.downcase)
        operations = Intelligence::ActionLanguage.set_selected(operations, op["ref"], false)
      end
      batch = {"intent" => "account.create_batch", "parameters" => {"operations" => Intelligence::ActionLanguage.flatten(operations), "batch_key" => SecureRandom.uuid},
               "missing_fields" => [], "ambiguities" => []}
      questions = (@intent.kind == "HYBRID") ? (question_steps || []) : []
      Protocol.sanitize_plan({"kind" => "plan", "steps" => questions + [batch]})
    end

    # NL2Answer: a question System 1 does not cover but the answer planner does (account questions). When System 1
    # understands it, nil lets the usual route answer it.
    def answer_plan(text)
      return nil if system_one&.parse(text)&.plan?
      step = Intelligence::AnswerPlanner.step(text) or return nil
      Protocol.sanitize_plan({"kind" => "plan", "steps" => [step]})
    end

    # Read steps for the question sentences (System 1, else the answer planner); nil when one is not understood.
    def question_steps
      @intent.questions.flat_map do |text|
        parsed = system_one&.parse(text)
        reads = parsed&.plan? ? parsed.plan["steps"].select { |step| Registry.fetch(step["intent"])&.read? } : []
        reads = [Intelligence::AnswerPlanner.step(text)].compact if reads.empty?
        return nil if reads.empty?
        reads
      end
    end

    # HYBRID: each sentence on its own (questions → reads, changes → actions), composed into one plan whose reads
    # are answered before the changes are previewed. A relative budget change after a spending question in the same
    # category uses that spending as its base when no budget exists yet (a declared dependency).
    def hybrid_plan
      steps = question_steps or return nil
      @intent.clauses.reject { |clause| clause.kind == "question" }.each do |clause|
        hint = SystemOne::Extractor.new(categories: @context.categories).call(clause.text).category_hint
        if (budget = Intelligence::BudgetAdjustment.step(clause.text, category_hint: hint))
          steps << budget
        else
          parsed = system_one&.parse(clause.text)
          return nil unless parsed&.plan?
          steps.concat(parsed.plan["steps"])
        end
      end
      return nil if steps.empty? || steps.size > Protocol::MAX_STEPS || steps.none? { |step| Registry.fetch(step["intent"])&.mutation? }
      steps.each_with_index do |step, index|
        next unless step["intent"] == "budget.update" && step.dig("parameters", "change_percent")
        budget_params = step.fetch("parameters")
        next if budget_params["project"].present?
        matching_read = steps.first(index).any? do |read|
          params = read.fetch("parameters")
          read["intent"] == "spending.query" && params["category"] == budget_params["category"] &&
            params["query"].blank? && ["last_month", last_month_range].include?(params["period"])
        end
        budget_params["base"] = "last_month_spending" if matching_read
      end
      Protocol.sanitize_plan({"kind" => "plan", "steps" => steps})
    end

    def last_month_range
      from, to, = Values.period("period", "last_month", @context.today)
      "#{from.iso8601}..#{to.iso8601}"
    end

    # Preview edits (billie-actions/1: field values and selections) applied to the account.create_batch step.
    def apply_edits(raw_steps, edits)
      index = raw_steps.index { |step| step["intent"] == "account.create_batch" }
      raise Stop, "edits_unsupported" unless index
      operations = Intelligence::ActionLanguage.expand(raw_steps[index].dig("parameters", "operations"))
      edited = Intelligence::ActionLanguage.apply_edits(operations, edits)
      raw_steps.each_with_index.map do |step, i|
        (i == index) ? step.merge("parameters" => step["parameters"].merge("operations" => Intelligence::ActionLanguage.flatten(edited))) : step
      end
    rescue Intelligence::ActionLanguage::Invalid
      raise Stop, "edits_invalid"
    end

    # Learning signal of an edit: field names and entity kinds only (never values).
    def edit_feedback(raw_steps, edits)
      return nil unless edits.is_a?(Array) && edits.any?
      batch = raw_steps.find { |step| step["intent"] == "account.create_batch" }
      entities = Array(batch&.dig("parameters", "operations")).to_h { |item| [item["ref"], item["entity"]] }
      {"edited_fields" => edits.filter_map { |e| e["field"] if e.is_a?(Hash) && Intelligence::ActionLanguage::FIELDS.include?(e["field"]) }.uniq.sort,
       "deselected" => edits.filter_map { |e| entities[e["ref"]] if e.is_a?(Hash) && e["selected"] == false }.uniq.sort,
       "intent_kind" => @record&.rule_id.to_s.split(":")[1]}
    end

    def system_one
      return nil if @system_one_factory.nil?
      @system_one ||= (@system_one_factory == :default) ? SystemOne::Parser.new(user: @user, context: @context) : @system_one_factory.call(@user, @context)
    end

    # Side-effect-free comparison of shadow rules with the authoritative plan (Phase 8.4). Never executes,
    # never calls a provider, stores no text; a failure here never affects the command.
    def shadow(plan, route)
      return unless plan && plan["kind"] == "plan"
      Learning::ShadowRunner.new(context: @context, user: @user).compare(@shadow_text, plan, route: route, request: @record)
    rescue => error
      Rails.logger.warn("[billie_command] shadow comparison failed: #{error.class}")
    end

    def interpreter
      @interpreter ||= @interpreter_factory ? @interpreter_factory.call(@user, @context) : SystemTwo::Interpreter.new(user: @user, context: @context)
    end

    # ---------------------------------------------------------------- processing

    def process(raw_steps, execution: nil)
      steps = begin
        raw_steps.map { |raw| validator.step(raw) }
      rescue Execution::Validator::Rejected => rejected
        return fail!(rejected.code, status: "unsupported", execution: execution, committed: false)
      end
      @events.emit("parameters.resolved", status: "validating", params: {steps: steps.map { |step| {intent: step.command.id, fields: step.params.keys} }})
      # The first step with problems is asked about; nothing runs until the whole plan is complete.
      steps.each_with_index do |step, index|
        next if step.issues.empty?
        questions = step.issues.map { |issue| question_for(step, issue) }
        return ask(raw_steps, index, questions, steps, execution)
      end
      if steps.all? { |step| step.command.read? }
        @events.emit("command.executing", status: "executing")
        cards = run_reads(steps, raw_steps)
        return if cards.nil?
        @record.update!(status: "completed", validation_outcome: "valid", execution_outcome: "read")
        @events.emit("command.completed", status: "completed", payload: {cards: cards, committed: false})
        return
      end
      # HYBRID: the question part is answered now (read-only, no confirmation); the change waits for confirmation.
      answers = []
      if steps.any? { |step| step.command.read? }
        answers = run_reads(steps.select { |step| step.command.read? }, raw_steps)
        return if answers.nil?
      end
      mutations = steps.select { |step| step.command.mutation? }
      prepared = []
      mutations.each do |step|
        outcome = handler(step).prepare(step, lock: false)
        return ask(raw_steps, steps.index(step), outcome.clarifications, steps, execution) if outcome.clarify?
        prepared << [step, outcome]
      end
      @events.emit("entities.resolved", status: "validating", params: {count: prepared.size})
      @events.emit("command.validating", status: "validating")
      offer_confirmation(raw_steps, steps, prepared, execution, answers)
    rescue Handlers::Base::Refused => refused
      fail!(refused.code, status: "rejected", execution: execution, committed: false)
    end

    # raw_steps nil (after a commit): a read that needs a question is skipped, the committed change stands.
    def run_reads(steps, raw_steps)
      remember_reads(steps)
      steps.filter_map do |step|
        outcome = handler(step).run(step)
        if outcome.clarify?
          next nil if raw_steps.nil?
          ask(raw_steps, steps.index(step), outcome.clarifications, steps, nil)
          return nil
        end
        card = outcome.card.merge(intent: step.command.id)
        (@turn["answers"] ||= []) << Conversation::Store.answer_facts(card) if @turn
        card
      end
    rescue Handlers::Base::Refused => refused
      fail!(refused.code, status: "rejected", committed: false)
      nil
    end

    # The plan's question steps, answered after its changes were committed. Best effort: a read that cannot run now
    # (refused, needs a question, database error, plan no longer valid) is skipped; the committed change stands.
    def post_commit_reads(execution)
      steps = validated(execution.plan["steps"]).select { |step| step.command.read? }
      remember_reads(steps)
      steps.filter_map do |step|
        outcome = begin
          ActiveRecord::Base.transaction(requires_new: true) { handler(step).run(step) }
        rescue StandardError => error # Refused, a database error, or a bug in the read handler
          Rails.logger.warn("[billie_command] read after commit skipped for user #{@user.id}: #{error.class}")
          next nil
        end
        next nil if outcome.clarify?
        card = outcome.card.merge(intent: step.command.id)
        (@turn["answers"] ||= []) << Conversation::Store.answer_facts(card) if @turn
        card
      end
    rescue Stop => stop
      Rails.logger.warn("[billie_command] reads after commit skipped for user #{@user.id}: #{stop.message}")
      []
    end

    # Bookkeeping after a commit failed part-way: write the minimum that keeps the stored state truthful.
    def settle_committed_records(execution)
      execution.class.where(id: execution.id, status: "committed").update_all(status: "completed", updated_at: Time.current)
      @record.class.where(id: @record.id).update_all(status: "completed", execution_outcome: "committed", confirmation_outcome: "confirmed", error_code: nil, updated_at: Time.current)
    rescue ActiveRecord::ActiveRecordError => error
      Rails.logger.warn("[billie_command] committed state not recorded for user #{@user.id}: #{error.class}")
    end

    # The read steps as validated (period resolved to dates), for "交通呢？" next turn.
    def remember_reads(steps)
      return unless @turn
      @turn["read_steps"] = steps.map do |step|
        params = step.params.to_h do |name, value|
          value = "#{value[0]&.iso8601 || (@context.today - 3650).iso8601}..#{value[1].iso8601}" if name == "period" && value.is_a?(Array)
          [name, value.is_a?(BigDecimal) ? value.to_s("F") : value]
        end
        {"intent" => step.command.id, "parameters" => params.select { |_k, v| v.is_a?(String) || v.is_a?(Integer) }.transform_values(&:to_s)}
      end
    end

    def offer_confirmation(raw_steps, steps, prepared, execution, answers = [])
      commands = steps.map(&:command)
      risk = Execution::RiskPolicy.plan_risk(commands)
      level = Execution::RiskPolicy.plan_confirmation(commands)
      token = SecureRandom.urlsafe_base64(32)
      execution ||= CommandExecution.new(user: @user, command_request: @record, idempotency_key: "req:#{@record.request_id}")
      execution.assign_attributes(status: "awaiting_confirmation", risk: risk, plan: with_learning(execution, {"steps" => raw_steps}), expires_at: @now + CONFIRMATION_TTL,
        preview: preview_for(prepared, risk, level), record_versions: prepared.map { |_step, outcome| outcome.versions }.reduce({}, :merge),
        confirmation_digest: digest(token), plan_digest: "pending")
      execution.save!
      execution.update!(plan_digest: binding_digest(execution, prepared))
      @record.update!(status: "confirmation", validation_outcome: "valid", confirmation_outcome: "pending")
      @turn["pending"] = {"execution_id" => execution.id, "intent" => commands.find(&:mutation?)&.id} if @turn
      @events.emit("command.confirmation_required", status: "confirmation", execution_id: execution.id,
        payload: execution.preview.merge("token" => token, "expires_at" => execution.expires_at.iso8601, "answers" => answers.presence).compact)
    end

    # The plan changed between preview and confirmation: show the new preview and ask again.
    def reissue(execution, prepared)
      token = SecureRandom.urlsafe_base64(32)
      if prepared.any? { |_step, outcome| outcome.clarify? }
        execution.update!(status: "awaiting_clarification", preview: {"clarifications" => prepared.flat_map { |_s, o| o.clarifications }.map(&:stringify_keys)})
        @events.emit("command.clarification_required", status: "clarification", execution_id: execution.id, params: {code: "stale_preview"},
          payload: {fields: execution.preview["clarifications"]})
        return
      end
      commands = prepared.map(&:first).map(&:command)
      execution.update!(preview: preview_for(prepared, execution.risk, Execution::RiskPolicy.plan_confirmation(commands)), confirmation_digest: digest(token),
        expires_at: @now + CONFIRMATION_TTL, record_versions: prepared.map { |_s, o| o.versions }.reduce({}, :merge))
      execution.update!(plan_digest: binding_digest(execution, prepared))
      @events.emit("command.confirmation_required", status: "confirmation", execution_id: execution.id, params: {code: "stale_preview"},
        payload: execution.preview.merge("token" => token, "expires_at" => execution.expires_at.iso8601))
    end

    def preview_for(prepared, risk, level)
      {"risk" => risk, "confirmation" => level, "undo" => (prepared.all? { |step, _o| step.command.undo == "reversible" }) ? "available" : "unavailable",
       "cards" => prepared.each_with_index.map { |(step, outcome), index| card_note(index).merge(outcome.card).merge(intent: step.command.id).deep_stringify_keys }}
    end

    # What the conversation established for this step's card (e.g. the answer a budget follow-up is based on). A note
    # never replaces what the handler computed.
    def card_note(index)
      note = Array(@card_notes)[index]
      note.is_a?(Hash) ? note.transform_keys(&:to_sym).except(:intent, :type, :changes, :operations) : {}
    end

    def ask(raw_steps, index, questions, steps, execution)
      execution ||= CommandExecution.new(user: @user, command_request: @record, idempotency_key: "req:#{@record.request_id}")
      risk = Execution::RiskPolicy.plan_risk(steps.map(&:command))
      fields = questions.map { |q| q.deep_stringify_keys }
      execution.assign_attributes(status: "awaiting_clarification", risk: risk, plan: with_learning(execution, {"steps" => raw_steps, "focus" => index}), plan_digest: "clarification",
        preview: {"clarifications" => fields, "intent" => steps[index]&.command&.id}, expires_at: @now + CONFIRMATION_TTL)
      execution.save!
      @record.update!(status: "clarification", validation_outcome: "clarification")
      @events.emit("command.clarification_required", status: "clarification", execution_id: execution.id,
        params: {intent: steps[index]&.command&.id}, payload: {fields: fields})
    end

    # The sanitized form of the command (never the text) rides along on the execution for learning.
    def with_learning(execution, plan)
      stash = @learning || (execution.plan.is_a?(Hash) && execution.plan["learning"])
      stash ? plan.merge("learning" => stash) : plan
    end

    def question_for(step, issue)
      field = issue[:field]
      spec = step.command.param(field)
      if step.command.id == "transaction.batch_create" && (match = /\Aitems\.(\d+)\.account\z/.match(field))
        item = step.params.fetch("items").fetch(match[1].to_i)
        purpose = (item["transaction_type"] == "income") ? :income : :spending
        options = resolver.account_options(purpose, currency: item["currency"])
        return {field: field, code: issue[:code], type: "account", options: options.first(50)}
      end
      options = case spec&.type
      when "account" then resolver.account_options(account_purpose(step, field))
      when "category" then resolver.category_options
      when "enum", "page" then spec.values.map { |value| {value: value, label: value} }
      else []
      end
      {field: field, code: issue[:code], type: spec&.type, options: options.first(50)}
    end

    def account_purpose(step, field)
      case step.command.id
      when "transaction.create", "transaction.batch_create" then (step.params["transaction_type"] == "income") ? :income : :spending
      when "transfer.create" then (field == "to_account") ? :transfer_to : :transfer_from
      else :any
      end
    end

    # An answered account question for an entry is a hint, recorded as a SUGGESTION only (Phase 7.7): it is
    # offered first next time, and becomes a trusted default only when the person confirms it explicitly.
    def learn_from_answers(step, answers)
      return unless step && %w[transaction.create transaction.batch_create].include?(step["intent"]) && answers["account"].to_s.match?(/\A\d+\z/)
      return unless @user.finance_bank_accounts.exists?(id: answers["account"])
      kind = (step.dig("parameters", "transaction_type") == "income") ? "income" : "expense"
      SystemOne::Personalization.new(@user).suggest!("default_account", kind, answers["account"])
    rescue ActiveRecord::ActiveRecordError => error
      Rails.logger.warn("[billie_command] suggestion not recorded: #{error.class}")
    end

    # Only asked fields are written; values are strings (ids for entities) and are validated again.
    def apply_answer(steps, index, field, value)
      return unless value.is_a?(String) && value.length <= 200
      step = steps[index] or return
      if (match = field.match(/\Aitems\.(\d+)\.(\w+)\z/))
        item = Array(step.dig("parameters", "items"))[match[1].to_i]
        item[match[2]] = value if item.is_a?(Hash)
      else
        step["parameters"][field] = value
        step["missing_fields"] = Array(step["missing_fields"]) - [field]
      end
    end

    def validated(raw_steps)
      @context ||= ContextBuilder.new(@user).build(locale: @record&.locale, now: @now)
      raw_steps.map { |raw| validator.step(raw) }.tap do |steps|
        raise Stop, "stale_plan" if steps.any? { |step| step.issues.any? }
      end
    rescue Execution::Validator::Rejected
      raise Stop, "unsupported_command"
    end

    def validator = @validator ||= Execution::Validator.new(user: @user, context: @context)
    def resolver = @resolver ||= Execution::EntityResolver.new(@user, @context)

    def handler(step) = handler_for(step.command)

    def handler_for(command)
      @handlers ||= {}
      @handlers[command.handler] ||= Handlers.const_get(command.handler, false).new(user: @user, context: @context, resolver: resolver, urls: @urls)
      @handlers[command.handler].tap { |h| h.origin = agent_origin? ? "agent" : nil }
    end

    # Whether an AI agent proposed this plan: a structured tool call (route "agent") or the agent's free-text tool
    # (origin "agent", any route). Read from the stored request, so it holds at clarify, confirm and undo too.
    def agent_origin? = @forced_plan.present? || @origin == "agent" || @record&.route == "agent" || @record&.origin == "agent"

    # ---------------------------------------------------------------- binding, recovery, failures

    # HMAC over everything the confirmation is bound to: person, execution, exact plan steps, the
    # operations shown and the versions of the records they touch.
    def binding_digest(execution, prepared)
      payload = canonical([@user.id, execution.id, execution.plan["steps"], prepared.map { |_s, o| o.operations }, prepared.map { |_s, o| o.versions }])
      OpenSSL::HMAC.hexdigest("SHA256", Rails.application.secret_key_base, "billie-command-binding:#{payload}")
    end

    def digest(token) = OpenSSL::HMAC.hexdigest("SHA256", Rails.application.secret_key_base, "billie-command-token:#{@user.id}:#{token}")

    def digest_matches?(stored, token) = stored.present? && ActiveSupport::SecurityUtils.secure_compare(stored, digest(token))

    def canonical(value)
      case value
      when Hash then "{" + value.map { |k, v| [k.to_s, v] }.sort_by(&:first).map { |k, v| "#{k.to_json}:#{canonical(v)}" }.join(",") + "}"
      when Array then "[" + value.map { |v| canonical(v) }.join(",") + "]"
      when BigDecimal then value.to_s("F").to_json
      when Date, Time then value.iso8601.to_json
      when Symbol then value.to_s.to_json
      else value.to_json
      end
    end

    def find_execution(id)
      raise ActiveRecord::RecordNotFound unless id.to_s.match?(Protocol::UUID)
      CommandExecution.owned_by(@user).find(id)
    end

    def attach(execution)
      @record = execution.command_request
      @events.bind(request_id: @record.request_id, execution_id: execution.id)
      @context ||= ContextBuilder.new(@user).build(locale: @record.locale, current_page: @record.current_page, now: @now)
    end

    # A request id seen before (retry, refresh, reconnect): report its state, never process it again.
    def recover(record)
      @record = record
      execution = record.executions.order(:created_at).last
      return recover_execution(execution, replayed: true) if execution
      @events.emit("command.recovered", status: record.status, params: {code: record.error_code}.compact, payload: {committed: false, replayed: true})
      nil
    end

    def recover_execution(execution, replayed: false)
      @events.bind(execution_id: execution.id)
      payload = {status: execution.status, committed: %w[committed completed].include?(execution.status) || (execution.status == "undone"), replayed: replayed}
      case execution.status
      when "completed", "committed"
        undo = execution.undo_token_digest && execution.undone_at.nil? && execution.undo_expires_at&.>(@now)
        @events.emit("command.completed", status: execution.status, execution_id: execution.id, payload: payload.merge(cards: execution.result.to_h["cards"], undo_available: !!undo))
      when "awaiting_confirmation"
        # The token is not stored; a recovered confirmation needs a fresh one.
        token = SecureRandom.urlsafe_base64(32)
        execution.update!(confirmation_digest: digest(token))
        @events.emit("command.confirmation_required", status: "confirmation", execution_id: execution.id, payload: execution.preview.merge("token" => token, "expires_at" => execution.expires_at.iso8601))
      when "awaiting_clarification"
        @events.emit("command.clarification_required", status: "clarification", execution_id: execution.id, payload: {fields: execution.preview["clarifications"]})
      when "undone"
        @events.emit("command.undone", status: "undone", execution_id: execution.id, payload: payload)
      when "cancelled"
        @events.emit("command.cancelled", status: "cancelled", execution_id: execution.id, payload: payload)
      else
        @events.emit("command.failed", status: execution.status, execution_id: execution.id, payload: payload)
      end
      nil
    end

    def fail!(code, status: "failed", execution: nil, committed: false, params: {})
      @record&.update!(status: if status == "unsupported"
                                 "unsupported"
                               else
                                 ((status == "rejected") ? "rejected" : "failed")
                               end, error_code: code.to_s.first(48),
        execution_outcome: (committed ? "committed" : "not_committed"))
      @events.emit("command.failed", status: status, execution_id: execution&.id, params: params.merge(code: code), payload: {committed: committed})
      true
    end

    def finish_request(started)
      @record&.update_columns(total_ms: (@record.total_ms.to_i + elapsed(started)), updated_at: Time.current)
      nil
    end

    def plan_type(plan)
      return plan["kind"] unless plan["kind"] == "plan"
      return "multi" if plan["steps"].size > 1
      Registry.fetch(plan["steps"].first["intent"])&.type || "unknown"
    end

    def clock = Process.clock_gettime(Process::CLOCK_MONOTONIC)
    def elapsed(started) = ((clock - started) * 1000).round
  end
end
