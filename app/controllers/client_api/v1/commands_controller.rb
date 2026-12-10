module ClientApi
  module V1
    # Billie Command for local-first apps (the desktop app; docs/architecture/billie-command.md §Cross-platform).
    # Their financial data lives on the device, so the server only INTERPRETS: it turns text into a validated
    # billie-command/1.0 plan (System 1 on the server first, BillieWeather AI only when System 1 abstains) and the
    # app resolves, previews, confirms, executes and undoes it locally with its own trusted executor. Nothing here
    # reads or writes financial records.
    #
    # The app may send the names of its own accounts and categories as prompt context. They are the person's own
    # labels, bounded and used only to word the plan; they never establish identity, ownership or permission.
    class CommandsController < BaseController
      MAX_BODY = 32.kilobytes
      MAX_ACCOUNTS = 100
      MAX_CATEGORIES = 200
      REF = /\A[A-Za-z0-9_-]{1,40}\z/
      # How long the interpreted plan is kept for a retry of the same request id (lost response, reconnect). Erased
      # afterwards by BillieCommand::Observability::Retention.
      REPLAY_TTL = 1.day
      # A request still "received" after this long was interrupted (the process died or the client went away); a
      # retry of its id interprets it again instead of waiting forever. Longer than the interpreter's whole budget.
      IN_PROGRESS_WINDOW = (BillieCommand::SystemTwo::Interpreter::WALL_CLOCK_BUDGET + 30).seconds
      ClientAccount = Struct.new(:id, :display_name, :custom_name, :name, :bank_name, :last4, :currency, :account_type, keyword_init: true)

      before_action :authenticate_client!
      before_action :parse_body, only: :interpret
      rate_limit to: 40, within: 1.minute, only: :interpret, by: -> { current_user&.id || request.remote_ip }, scope: "client_api/commands",
        with: -> { render json: {error: "rate_limited"}, status: :too_many_requests }

      def registry
        available = BillieCommand::Registry.available_for(current_user).map(&:id)
        manifest = BillieCommand::Registry.manifest
        render json: manifest.merge(commands: manifest[:commands].select { |command| available.include?(command[:id]) })
      end

      def interpret
        events = BillieCommand::Observability::EventStream.new
        request_data = BillieCommand::Protocol.parse_request(@body.merge("client" => "desktop"))
        events.bind(request_id: request_data.request_id)
        record, created = BillieCommand::Observability::RequestLogger.start(current_user, request_data)
        return replay(record, request_data, events) unless created || resume_interrupted?(record, request_data)
        events.emit("command.received", status: "received")
        context = client_context(request_data)
        started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
        plan, route, rule = interpret_text(request_data, context, record, events)
        unless plan
          return render json: {plan: nil, route: record.route, rule_id: nil, events: events.log}
        end
        intents = plan["steps"].map { |step| step["intent"] }
        # The plan is kept for REPLAY_TTL so a retry of this request id gets the same answer without a second
        # provider call (and without a second charge).
        record.update!(status: (plan["kind"] == "unsupported") ? "unsupported" : "interpreted", intent: intents.first, intents: intents,
          command_type: plan["kind"], parse_ms: elapsed(started), total_ms: elapsed(started),
          interpretation: {"plan" => plan, "route" => route, "rule_id" => rule}, interpretation_expires_at: REPLAY_TTL.from_now)
        events.emit("intent.resolved", status: "interpreted", params: {intents: intents, route: route})
        render json: {plan: plan, route: route, rule_id: rule, events: events.log}
      rescue BillieCommand::Protocol::Invalid => error
        render json: {error: "invalid_request", code: error.code}, status: :unprocessable_entity
      end

      private

      # A request id seen before (retry after a lost response, reconnect, double submit): the original result is
      # returned, never a second interpretation. The same id with different words is a client error (409).
      def replay(record, request_data, events)
        unless BillieCommand::Observability::RequestLogger.same_input?(record, request_data)
          return render json: {error: "request_id_reused"}, status: :conflict
        end
        stored = record.interpretation if record.interpretation_expires_at&.future?
        if stored.is_a?(Hash) && stored["plan"].is_a?(Hash)
          events.emit("command.recovered", status: record.status, params: {code: "replayed"}, payload: {committed: false, replayed: true})
          return render json: {plan: stored["plan"], route: stored["route"], rule_id: stored["rule_id"], replayed: true, events: events.log}
        end
        if record.status == "failed"
          events.emit("command.failed", status: "failed", params: {code: record.error_code.presence || "ai_failed"}, payload: {committed: false, replayed: true})
          return render json: {plan: nil, route: record.route, rule_id: nil, replayed: true, events: events.log}
        end
        # Still being interpreted by the first request ("in_progress": ask again shortly with the same id), or its
        # stored plan has been erased ("duplicate_request": send the command as a new request).
        code = (record.status == "received") ? "in_progress" : "duplicate_request"
        events.emit("command.recovered", status: record.status, params: {code: code}, payload: {committed: false, replayed: true})
        render json: {plan: nil, route: record.route, rule_id: record.rule_id, replayed: true, pending: code == "in_progress", events: events.log}
      end

      # Takes over a request that was received but never finished (interrupted before any result was stored). Exactly
      # one retry wins the conditional update; any other sees it as in progress.
      def resume_interrupted?(record, request_data)
        return false unless record.status == "received" && BillieCommand::Observability::RequestLogger.same_input?(record, request_data)
        BillieCommand::CommandRequest.where(id: record.id, status: "received", updated_at: ..IN_PROGRESS_WINDOW.ago)
          .update_all(updated_at: Time.current) == 1
      end

      # System 1 on the server, then System 2 only when System 1 abstains. Returns [plan, route, rule_id] or nil.
      def interpret_text(request_data, context, record, events)
        local = BillieCommand::SystemOne::Parser.new(user: current_user, context: context, personalization: ClientPersonalization.new(current_user)).parse(request_data.normalized)
        if local.plan? || local.no_action?
          rule = (local.rule_key || "guard:#{local.reason}").first(80)
          record.update!(route: "system1_server", rule_id: rule, rule_version: local.rule_version.to_s.first(16).presence)
          events.emit("intent.resolving", status: "interpreting", params: {route: "system1_server"})
          return [local.plan, "system1_server", rule]
        end
        record.update!(route: "system2")
        events.emit("intent.resolving", status: "interpreting", params: {route: "system2"})
        result = BillieCommand::SystemTwo::Interpreter.new(user: current_user, context: context).interpret(request_data.normalized)
        record.update!(provider: result.provider, model: result.model.to_s.first(120), prompt_version: result.prompt_version, input_tokens: result.input_tokens,
          output_tokens: result.output_tokens, cost_micros: result.cost_micros, cost_kind: result.cost_kind, usage_event_ids: result.usage_event_ids,
          repair_attempted: result.repaired)
        [BillieCommand::Protocol.sanitize_plan(result.plan), "system2", nil]
      rescue BillieCommand::Protocol::Invalid
        fail_with(record, events, "ai_invalid_result")
      rescue Ai::Error => error
        code = case error.code
        when :consent_required, :blocked_by_policy then "ai_not_allowed"
        when :sensitive_content then "sensitive_content"
        when :not_configured, :unsupported then "ai_unavailable"
        when :invalid_result then "ai_invalid_result"
        else "ai_failed"
        end
        fail_with(record, events, code)
      end

      def fail_with(record, events, code)
        record.update!(status: "failed", error_code: code, execution_outcome: "not_committed")
        events.emit("command.failed", status: "failed", params: {code: code}, payload: {committed: false})
        nil
      end

      # Trusted runtime context (date, time zone, base currency, modules) from the server; the account and category
      # names from the app, bounded. Account refs are the app's own opaque ids, echoed back in the plan.
      def client_context(request_data)
        base = BillieCommand::ContextBuilder.new(current_user).build(locale: request_data.locale, current_page: request_data.current_page)
        entities = @body["entities"].is_a?(Hash) ? @body["entities"] : {}
        accounts = Array(entities["accounts"]).first(MAX_ACCOUNTS).filter_map do |raw|
          next unless raw.is_a?(Hash) && raw["ref"].to_s.match?(REF)
          name = BillieCommand::Normalizer.call(raw["name"].to_s).first(60)
          next if name.empty?
          type = raw["type"].to_s.presence_in(BillieCommand::Registry::ACCOUNT_TYPES) || "other"
          currency = raw["currency"].to_s.upcase.presence_in(Finance::Fx::Registry::UNITS.keys)
          # The leading word of a multi-word name ("Chase" in "Chase Sapphire") is how people usually say it; System 1
          # matches it like a bank name (only when it is at least three characters).
          lead = name.split(/\s+/).first if name.include?(" ")
          ClientAccount.new(id: raw["ref"].to_s, display_name: name, name: name, bank_name: lead, currency: currency, account_type: type)
        end
        categories = Array(entities["categories"]).first(MAX_CATEGORIES).filter_map do |name|
          next unless name.is_a?(String)
          BillieCommand::Normalizer.call(name).first(60).presence
        end
        refs = accounts.index_by(&:id)
        base.with(accounts: accounts.map { |a| {ref: a.id, name: a.display_name, type: a.account_type, currency: a.currency} },
          categories: categories.presence || base.categories, account_refs: refs)
      end

      def parse_body
        raw = request.raw_post
        return render json: {error: "too_large"}, status: :content_too_large if raw.bytesize > MAX_BODY
        @body = raw.empty? ? {} : JSON.parse(raw)
        render json: {error: "malformed"}, status: :bad_request unless @body.is_a?(Hash)
      rescue JSON::ParserError
        render json: {error: "malformed"}, status: :bad_request
      end

      def elapsed(started) = ((Process.clock_gettime(Process::CLOCK_MONOTONIC) - started) * 1000).round

      # The person's confirmed category words apply on every device; account aliases point at server account ids,
      # which mean nothing on the device, so they are left out here.
      class ClientPersonalization
        def initialize(user)
          @inner = BillieCommand::SystemOne::Personalization.new(user)
        end

        def account_aliases = {}
        def category_aliases = @inner.category_aliases
        def touch_used!(*args) = @inner.touch_used!(*args)
      end
    end
  end
end
