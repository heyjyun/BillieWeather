require "digest"

module Finance
  # Draft-to-action lifecycle for whole budget plans (spec §9.4/§9.5/§11 "Create with Billie"):
  #
  #   propose(plan)          normalize + validate server-side + method-aware impact preview, NO mutation;
  #                          returns a signed, expiring proposal token bound to user, book, environment and
  #                          the exact plan digest.
  #   revise(token, plan)    the person (or Billie) edited the draft: same as propose, keeping what the
  #                          proposal replaces; the old token stays valid only for its own plan.
  #   confirm(token:, plan:, idempotency_key:, confirmed:, activate:)
  #                          explicit confirmation (confirmed must be literally true) → re-validate against
  #                          current state → persist through Finance::BudgetActions in ONE transaction, as a
  #                          draft (activate: false, "Save the draft") or activated (draft → active through
  #                          BudgetActions#transition_status). Replaying the same key returns the same budget.
  #   reject(token) / cancel(token)   verify and drop: never mutates.
  #   load(id)               a saved draft back into an editable plan + fresh proposal token (replaces: id).
  #   activate(id, ...)      confirm a saved draft (draft → active), idempotent.
  #   discard(id, ...)       delete a saved draft (only status "draft").
  #   undo(undo_token)       safe undo of confirm: only while the budget is unchanged since; restores a
  #                          replaced draft.
  #
  # System 0 only: no model call, no calculation of its own — amounts are checked for format/bounds here and
  # every financial number comes from Finance::BudgetEngine / Finance::Budget#status_on; every write goes
  # through Finance::BudgetActions. Language understanding stays in the shared Billie Command pipeline
  # (a handler there turns a conversation into the `plan` hash below and calls this service).
  #
  # Plan shape (string keys; amounts are decimal strings in major units):
  #   {name, purpose, method, period, currency, scope ("" | "category:<name>" | "project:<id>"), amount,
  #    alert_percent, assumptions: [text], funding: {income_stability, expected_income, confirmed_funds},
  #    lines: [{label, amount | percent, kind: spending|savings|debt, category, source: {kind, provider,
  #    retrieved_at, note}}], goal: {target_amount, target_date, frequency, contributed}, forecast: {...}}
  class BudgetDrafts
    SOURCE_KINDS = %w[verified historical user estimate unknown].freeze
    LINE_KINDS = %w[spending savings debt].freeze
    STABILITY = %w[stable irregular unknown].freeze
    MAX_LINES = 50
    AMOUNT = /\A(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?\z/
    UNDO_TTL = 10.minutes # same window as BillieCommand::Gateway::UNDO_TTL
    UUID_NAMESPACE = "6f1e1f4e-3c4b-5d8a-9b77-1d2a1c0b0d11"

    Result = Data.define(:ok, :code, :errors, :warnings, :plan, :preview, :token, :expires_at, :budget, :undo_token, :replayed, :activatable) do
      def initialize(ok:, code: nil, errors: [], warnings: [], plan: nil, preview: nil, token: nil, expires_at: nil, budget: nil,
        undo_token: nil, replayed: false, activatable: false) = super
    end

    def self.ttl = (ENV["BILLIE_BUDGET_DRAFT_TTL_MINUTES"].presence || "30").to_i.clamp(1, 1440).minutes

    # The deployment the proposal was made in: a Development token never confirms in Production.
    def self.environment = "#{Rails.env}:#{ENV["BILLIE_DB_ENV"].presence || "local"}"

    def initialize(user, book: nil)
      @user = user
      @book = book || Book.default_for(user)
      raise ArgumentError, "book outside user" unless @book.user_id == user.id
    end

    attr_reader :user, :book

    # ---- proposal -------------------------------------------------------------------------------------

    def propose(plan, replaces: nil)
      normalized, errors = normalize(plan)
      replaced = replaces && draft_budget(replaces)
      return failure("not_found") if replaces && replaced.nil?
      errors += state_errors(normalized, replaced) if errors.empty?
      return Result.new(ok: false, code: "invalid", errors: errors, plan: normalized) if errors.any?

      warnings, blockers = assess(normalized)
      expires_at = Time.current + self.class.ttl
      token = verifier.generate(binding(normalized).merge("r" => replaced && {"id" => replaced.id, "v" => version_of(replaced)}),
        expires_in: self.class.ttl, purpose: :proposal)
      Result.new(ok: true, plan: normalized, preview: preview(normalized), warnings: warnings + blockers, token: token,
        expires_at: expires_at.iso8601, activatable: blockers.empty?)
    end

    def revise(token, plan)
      payload = read(token)
      return failure(payload) if payload.is_a?(String)
      propose(plan, replaces: payload.dig("r", "id"))
    end

    def reject(token) = dismiss(token, "rejected")
    def cancel(token) = dismiss(token, "cancelled")

    # ---- confirmation ---------------------------------------------------------------------------------

    def confirm(token:, plan:, idempotency_key:, confirmed:, activate: true)
      return failure("confirmation_required") unless confirmed == true
      return failure("idempotency_key_required") unless idempotency_key.is_a?(String) && idempotency_key.length.between?(8, 100)
      payload = read(token)
      return failure(payload) if payload.is_a?(String)
      normalized, errors = normalize(plan)
      return Result.new(ok: false, code: "invalid", errors: errors) if errors.any?
      return failure("stale_proposal") unless payload["d"] == digest(normalized)

      uuid = idempotent_uuid(idempotency_key)
      if (existing = user.finance_budgets.find_by(uuid: uuid))
        return replay(existing, normalized)
      end

      replaced = nil
      if (ref = payload["r"])
        replaced = draft_budget(ref["id"])
        return failure("stale_proposal") unless replaced && version_of(replaced) == ref["v"]
      end
      errors = state_errors(normalized, replaced)
      return Result.new(ok: false, code: "invalid", errors: errors) if errors.any?
      _warnings, blockers = assess(normalized)
      return Result.new(ok: false, code: "not_activatable", errors: blockers) if activate && blockers.any?

      budget = nil
      Budget.transaction do
        replaced_plan = nil
        if replaced
          replaced.lock!
          raise ActiveRecord::Rollback unless replaced.status == "draft"
          replaced_plan = to_plan(replaced)
          raise ActiveRecord::Rollback unless actions.delete(replaced.id).ok
        end
        budget = persist(normalized, uuid: uuid, origin: {"digest" => digest(normalized), "replaced_plan" => replaced_plan})
        raise ActiveRecord::Rollback unless budget
        if activate && !actions.transition_status(budget.id, status: "active", reason: "billie_confirmed").ok
          budget = nil
          raise ActiveRecord::Rollback
        end
      end
      unless budget
        # A concurrent confirmation with the same key won the race: answer with its result.
        existing = user.finance_budgets.find_by(uuid: uuid)
        return existing ? replay(existing, normalized) : failure("execution_failed")
      end
      budget.reload
      Result.new(ok: true, budget: budget, plan: normalized, undo_token: undo_token_for(budget))
    rescue ActiveRecord::RecordNotFound
      failure("not_found")
    end

    # Confirm a saved draft (draft → active). Requires the version the person saw, so an edit made in the
    # meantime (another tab, another device) is never activated unseen.
    def activate(id, expected_version:, confirmed:)
      return failure("confirmation_required") unless confirmed == true
      budget = user.finance_budgets.find_by(id: id)
      return failure("not_found") unless budget
      return Result.new(ok: true, budget: budget, replayed: true) if budget.status == "active" && budget.revisions.where("reason = ?", "billie_confirmed").exists?
      return failure("not_draft") unless budget.status == "draft"
      return failure("stale_proposal") unless version_of(budget) == expected_version
      _warnings, blockers = assess(to_plan(budget))
      return Result.new(ok: false, code: "not_activatable", errors: blockers) if blockers.any?
      result = actions.transition_status(budget.id, status: "active", reason: "billie_confirmed")
      result.ok ? Result.new(ok: true, budget: result.budget.reload) : Result.new(ok: false, code: "invalid", errors: result.errors)
    end

    def discard(id, expected_version:)
      budget = user.finance_budgets.find_by(id: id)
      return failure("not_found") unless budget
      return failure("not_draft") unless budget.status == "draft"
      return failure("stale_proposal") unless version_of(budget) == expected_version
      actions.delete(budget.id)
      Result.new(ok: true)
    end

    def load(id)
      budget = draft_budget(id)
      return failure("not_found") unless budget
      propose(to_plan(budget), replaces: budget.id)
    end

    def drafts
      user.finance_budgets.where(status: "draft").includes(:allocations, :goal).order(:id).map do |budget|
        {id: budget.id, name: budget.name, method: budget[:method], period: budget.period, amount: money(budget.amount),
         currency: budget.currency || book.base_currency, version: version_of(budget)}
      end
    end

    def undo(undo_token)
      payload = begin
        verifier.verified(undo_token.to_s, purpose: :undo)
      rescue ActiveSupport::MessageVerifier::InvalidSignature
        nil
      end
      return failure("invalid_token") unless payload.is_a?(Hash)
      return failure("forbidden") unless payload["u"] == user.id && payload["b"] == book.id
      return failure("wrong_environment") unless payload["e"] == self.class.environment
      budget = user.finance_budgets.find_by(id: payload["id"])
      return failure("already_undone") unless budget
      return failure("changed_since") unless version_of(budget) == payload["v"]

      restored = nil
      ok = false
      Budget.transaction do
        budget.lock!
        replaced_plan = origin_of(budget)&.dig("replaced_plan")
        raise ActiveRecord::Rollback unless actions.delete(budget.id).ok
        if replaced_plan
          restored = persist(normalize(replaced_plan).first, uuid: SecureRandom.uuid, origin: {"digest" => nil, "restored" => true})
          raise ActiveRecord::Rollback unless restored
        end
        ok = true
      end
      ok ? Result.new(ok: true, budget: restored) : failure("conflict")
    end

    def version_of(budget)
      Digest::SHA256.hexdigest(budget.reload.attributes.sort.to_h.to_json).first(32)
    end

    private

    def actions = @actions ||= BudgetActions.new(user)
    def verifier = @verifier ||= Rails.application.message_verifier("finance.budget_drafts")
    def failure(code) = Result.new(ok: false, code: code)
    def digest(plan) = Digest::SHA256.hexdigest(canonical(plan).to_json)
    def idempotent_uuid(key) = Digest::UUID.uuid_v5(UUID_NAMESPACE, "#{user.id}:#{book.id}:#{key}")

    def binding(plan)
      {"u" => user.id, "b" => book.id, "e" => self.class.environment, "d" => digest(plan)}
    end

    # The proposal payload, or the refusal code: expired, forged, another user's, another book's, another
    # deployment's.
    def read(token)
      payload = verifier.verified(token.to_s, purpose: :proposal)
      return "expired" if payload.nil? && valid_signature?(token)
      return "invalid_token" unless payload.is_a?(Hash)
      return "forbidden" unless payload["u"] == user.id
      return "wrong_book" unless payload["b"] == book.id
      return "wrong_environment" unless payload["e"] == self.class.environment
      payload
    rescue ActiveSupport::MessageVerifier::InvalidSignature
      "invalid_token"
    end

    def valid_signature?(token)
      verifier.valid_message?(token.to_s)
    end

    def dismiss(token, code)
      payload = read(token)
      payload.is_a?(String) ? failure(payload) : Result.new(ok: true, code: code)
    end

    def replay(budget, plan)
      origin = origin_of(budget)
      return failure("idempotency_conflict") unless origin && origin["digest"] == digest(plan)
      Result.new(ok: true, budget: budget, plan: plan, replayed: true, undo_token: undo_token_for(budget))
    end

    def undo_token_for(budget)
      verifier.generate({"u" => user.id, "b" => book.id, "e" => self.class.environment, "id" => budget.id, "v" => version_of(budget)},
        expires_in: UNDO_TTL, purpose: :undo)
    end

    def draft_budget(id)
      user.finance_budgets.find_by(id: id, status: "draft")
    end

    def origin_of(budget)
      budget.revisions.reorder(:id).find { |revision| revision.snapshot["operation"] == "billie_draft" }&.snapshot
    end

    # ---- persistence: every write is a Finance::BudgetActions call ---------------------------------------

    def persist(plan, uuid:, origin:)
      created = actions.create(scope: plan["scope"], period: plan["period"], amount: plan["amount"],
        alert_percent: plan["alert_percent"], planning_method: plan["method"], status: "draft",
        name: plan["name"], purpose: plan["purpose"], currency: plan["currency"], uuid: uuid)
      raise ActiveRecord::Rollback unless created.ok
      budget = created.budget
      plan["lines"].each do |line|
        result = if plan["method"] == "percentage"
          actions.percentage(budget.id, label: line["label"], percent: line["percent"], category: line["category"])
        elsif line["amount"]
          actions.allocate(budget.id, label: line["label"], amount: line["amount"], kind: line["kind"], category: line["category"])
        end
        raise ActiveRecord::Rollback if result && !result.ok
      end
      raise ActiveRecord::Rollback if plan["forecast"] && !actions.forecast(budget.id, inputs: plan["forecast"]).ok
      if (goal = plan["goal"])
        raise ActiveRecord::Rollback unless actions.set_goal(budget.id, target_amount: goal["target_amount"], target_date: goal["target_date"], frequency: goal["frequency"]).ok
        raise ActiveRecord::Rollback if goal["contributed"] && !actions.goal_contribution(budget.id, amount: goal["contributed"]).ok
      end
      budget.revisions.create!(changed_by: user, reason: "billie_draft", snapshot: origin.merge("operation" => "billie_draft",
        "lines" => plan["lines"].map { |line| line.slice("label", "amount", "percent", "kind", "category", "source") },
        "assumptions" => plan["assumptions"], "funding" => plan["funding"]))
      budget
    rescue ActiveRecord::RecordNotFound
      raise ActiveRecord::Rollback
    end

    # A saved budget back into the plan shape (amounts/sources/assumptions come from its rows and the
    # billie_draft revision; nothing is recomputed).
    def to_plan(budget)
      origin = origin_of(budget) || {}
      known = (origin["lines"] || []).index_by { |line| line["label"] }
      percentages = budget.method_inputs.fetch("percentages", {})
      lines = budget.allocations.map do |row|
        {"label" => row.label, "amount" => money(row.planned_amount), "kind" => row.kind, "category" => row.category,
         "source" => known.dig(row.label, "source")}.compact
      end
      lines = percentages.map { |label, percent| {"label" => label, "percent" => percent, "source" => known.dig(label, "source")}.compact } if budget[:method] == "percentage"
      # Lines saved with an unknown amount have no allocation row yet; keep them in the plan.
      known.each_value { |line| lines << line if line["amount"].nil? && line["percent"].nil? && lines.none? { |l| l["label"] == line["label"] } }
      scope = if budget.project_id
        "project:#{budget.project_id}"
      else
        (budget.category ? "category:#{budget.category}" : "")
      end
      goal = budget.goal && {"target_amount" => money(budget.goal.target_amount), "target_date" => budget.goal.target_date&.iso8601,
                             "frequency" => budget.goal.frequency, "contributed" => budget.method_inputs["contributed"]}.compact
      {"name" => budget.name, "purpose" => budget.purpose, "method" => budget[:method], "period" => budget.period,
       "currency" => budget.currency, "scope" => scope, "amount" => money(budget.amount), "alert_percent" => budget.alert_percent.to_s,
       "lines" => lines, "goal" => goal, "forecast" => budget.method_inputs["forecast"], "assumptions" => origin["assumptions"],
       "funding" => origin["funding"]}.compact
    end

    # ---- validation (System 0) ----------------------------------------------------------------------

    def normalize(input)
      errors = []
      plan = input.respond_to?(:to_unsafe_h) ? input.to_unsafe_h : input
      return [{}, [{field: "plan", code: "invalid"}]] unless plan.is_a?(Hash)
      plan = plan.deep_stringify_keys
      method = plan["method"].presence || "simple"
      errors << {field: "method", code: "invalid"} unless Domain::BUDGET_METHODS.include?(method)
      period = plan["period"].presence || "month"
      errors << {field: "period", code: "invalid"} unless Domain::BUDGET_PERIODS.include?(period)
      currency = (plan["currency"].presence || book.base_currency).to_s.upcase
      errors << {field: "currency", code: "invalid"} unless Fx::Registry::SELECTABLE.include?(currency)
      name = plan["name"].to_s.strip
      errors << {field: "name", code: "too_long"} if name.length > 80
      purpose = plan["purpose"].to_s.strip.first(200).presence
      scope = plan["scope"].to_s
      errors << {field: "scope", code: "invalid"} unless scope.empty? || scope.match?(/\A(category:.{1,100}|project:\d+)\z/)
      alert = (plan["alert_percent"].presence || "90").to_s
      errors << {field: "alert_percent", code: "invalid"} unless alert.match?(/\A\d{1,3}\z/) && alert.to_i.between?(1, 100)

      lines = Array(plan["lines"])
      errors << {field: "lines", code: "too_many"} if lines.size > MAX_LINES
      errors << {field: "lines", code: "not_supported"} if method == "simple" && lines.any?
      seen = {}
      lines = lines.first(MAX_LINES).each_with_index.map do |line, index|
        line = line.is_a?(Hash) ? line.deep_stringify_keys : {}
        at = "lines[#{index}]"
        label = line["label"].to_s.strip
        errors << {field: "#{at}.label", code: "invalid"} unless label.length.between?(1, 100)
        errors << {field: "#{at}.label", code: "duplicate"} if seen[label.downcase]
        seen[label.downcase] = true
        source = source_of(line["source"], at, errors)
        kind = line["kind"].presence || "spending"
        errors << {field: "#{at}.kind", code: "invalid"} unless LINE_KINDS.include?(kind)
        normalized = {"label" => label, "kind" => kind, "category" => line["category"].to_s.strip.first(100).presence, "source" => source}
        if method == "percentage"
          percent = decimal(line["percent"], "#{at}.percent", errors, required: source["kind"] != "unknown", allow_zero: false)
          errors << {field: "#{at}.percent", code: "over_100"} if percent && BigDecimal(percent) > 100
          normalized["percent"] = percent
        else
          normalized["amount"] = decimal(line["amount"], "#{at}.amount", errors, required: source["kind"] != "unknown")
        end
        normalized.compact
      end

      goal = nil
      if plan["goal"].is_a?(Hash)
        g = plan["goal"].deep_stringify_keys
        goal = {"target_amount" => decimal(g["target_amount"], "goal.target_amount", errors, required: true, allow_zero: false),
                "target_date" => iso_date(g["target_date"], "goal.target_date", errors),
                "frequency" => g["frequency"].presence,
                "contributed" => decimal(g["contributed"], "goal.contributed", errors, required: false)}.compact
        errors << {field: "goal.frequency", code: "invalid"} unless goal["frequency"].nil? || %w[weekly monthly].include?(goal["frequency"])
      end
      errors << {field: "goal", code: "required"} if method == "goal" && goal.nil?

      forecast = nil
      if plan["forecast"].is_a?(Hash) || method == "revenue_expense"
        f = plan["forecast"].is_a?(Hash) ? plan["forecast"].deep_stringify_keys : {}
        forecast = Budget::FORECAST_FIELDS.to_h { |key| [key, decimal(f[key].presence || "0", "forecast.#{key}", errors, required: true)] }
      end

      amount = plan["amount"].presence
      amount ||= goal&.dig("target_amount") if method == "goal"
      amount ||= forecast&.dig("expected_revenue") if method == "revenue_expense" && forecast&.dig("expected_revenue").to_d.positive?
      amount = decimal(amount, "amount", errors, required: true, allow_zero: false)

      funding = nil
      if plan["funding"].is_a?(Hash)
        f = plan["funding"].deep_stringify_keys
        stability = f["income_stability"].presence || "unknown"
        errors << {field: "funding.income_stability", code: "invalid"} unless STABILITY.include?(stability)
        funding = {"income_stability" => stability,
                   "expected_income" => decimal(f["expected_income"], "funding.expected_income", errors, required: false),
                   "confirmed_funds" => decimal(f["confirmed_funds"], "funding.confirmed_funds", errors, required: false)}.compact
      end
      assumptions = Array(plan["assumptions"]).map { |a| a.to_s.strip.first(300) }.reject(&:empty?).first(20)

      normalized = {"name" => name.presence, "purpose" => purpose, "method" => method, "period" => period, "currency" => currency,
                    "scope" => scope, "amount" => amount, "alert_percent" => alert, "lines" => lines, "goal" => goal, "forecast" => forecast,
                    "funding" => funding, "assumptions" => assumptions.presence}.compact
      normalized["lines"] ||= []
      [normalized, errors]
    end

    # Errors that depend on the current database state, re-checked at confirmation (the state may have
    # changed since the preview): the scope must belong to this user and be free.
    def state_errors(plan, replaced)
      errors = []
      begin
        attrs = actions.resolve_scope(plan["scope"])
      rescue ActiveRecord::RecordNotFound
        return [{field: "scope", code: "not_found"}]
      end
      taken = user.finance_budgets.where(period: plan["period"], category: attrs[:category], project_id: attrs[:project_id])
      taken = taken.where.not(id: replaced.id) if replaced
      errors << {field: "scope", code: "taken", budget_id: taken.first.id} if taken.exists?
      if plan["method"] == "zero_based"
        allocated = plan["lines"].sum { |line| line["amount"].to_d }
        errors << {field: "lines", code: "over_allocated"} if allocated > plan["amount"].to_d
      end
      if plan["method"] == "percentage"
        rows = plan["lines"].filter_map { |line| line["percent"] && {label: line["label"], percent: BigDecimal(line["percent"])} }
        errors << {field: "lines", code: "over_100"} unless BudgetEngine.percentage_plan(BigDecimal(plan["amount"]), rows)[:valid]
      end
      errors
    end

    # [warnings, activation blockers]. Blockers still allow saving the draft.
    def assess(plan)
      warnings = []
      blockers = []
      unknown = plan["lines"].select { |line| line.dig("source", "kind") == "unknown" }
      blockers << {field: "lines", code: "unknown_values", labels: unknown.map { |l| l["label"] }} if unknown.any?
      amount = plan["amount"].to_d
      allocated = plan["lines"].sum { |line| line["amount"].to_d }
      if plan["method"] == "zero_based" && unknown.empty? && allocated != amount
        blockers << {field: "lines", code: "not_fully_allocated", unallocated: money(amount - allocated)}
      end
      if %w[category envelope hybrid goal revenue_expense].include?(plan["method"]) && allocated > amount
        warnings << {field: "lines", code: "over_allocated", over: money(allocated - amount)}
      end
      funding = plan["funding"] || {}
      if funding["income_stability"] == "irregular" && funding["expected_income"] &&
          funding["expected_income"].to_d > funding["confirmed_funds"].to_d
        warnings << {field: "funding", code: "expected_not_confirmed", confirmed: funding["confirmed_funds"], expected: funding["expected_income"]}
      end
      warnings << {field: "currency", code: "differs_from_book", book: book.base_currency} if plan["currency"] != book.base_currency
      estimated = plan["lines"].select { |line| line.dig("source", "kind") == "estimate" }
      warnings << {field: "lines", code: "estimated_values", labels: estimated.map { |l| l["label"] }} if estimated.any?
      [warnings, blockers]
    end

    def source_of(raw, at, errors)
      raw = raw.is_a?(Hash) ? raw.deep_stringify_keys : {}
      kind = raw["kind"].presence || "user"
      errors << {field: "#{at}.source.kind", code: "invalid"} unless SOURCE_KINDS.include?(kind)
      source = {"kind" => kind, "provider" => raw["provider"].to_s.strip.first(100).presence,
                "retrieved_at" => (iso_time(raw["retrieved_at"]) ? raw["retrieved_at"].to_s.strip.first(40) : nil),
                "currency" => raw["currency"].to_s.upcase.strip.first(3).presence,
                "note" => raw["note"].to_s.strip.first(300).presence}.compact
      # Never present a price as verified without where and when it was retrieved (§10).
      if kind == "verified"
        errors << {field: "#{at}.source", code: "unverified"} unless source["provider"] && iso_time(source["retrieved_at"])
      end
      source
    end

    def decimal(value, field, errors, required:, allow_zero: true)
      text = value.to_s.strip
      if text.empty?
        errors << {field: field, code: "required"} if required
        return nil
      end
      amount_valid = AMOUNT.match?(text) && (number = BigDecimal(text.delete(","))) < 10**13 && (allow_zero || number.positive?)
      unless amount_valid
        errors << {field: field, code: "invalid_amount"}
        return nil
      end
      money(number)
    end

    def iso_date(value, field, errors)
      return nil if value.blank?
      Date.iso8601(value.to_s).iso8601
    rescue Date::Error
      errors << {field: field, code: "invalid_date"}
      nil
    end

    def iso_time(value)
      Time.iso8601(value.to_s)
    rescue ArgumentError
      nil
    end

    def money(value)
      integer, fraction = BigDecimal(value.to_s).round(2).to_s("F").split(".")
      "#{integer}.#{fraction.to_s.ljust(2, "0")}"
    end

    def canonical(value)
      case value
      when Hash then value.keys.map(&:to_s).sort.to_h { |key| [key, canonical(value[key] || value[key.to_sym])] }
      when Array then value.map { |item| canonical(item) }
      else value
      end
    end

    # ---- impact preview (numbers from BudgetEngine / Budget#status_on only) ---------------------------

    def preview(plan)
      today = user.finance_today
      tree = CategoryTree.new(user)
      attrs = actions.resolve_scope(plan["scope"])
      amount = BigDecimal(plan["amount"])
      alert = plan["alert_percent"].to_i
      probe = ->(category) {
        # Built outside the user's association: a preview probe must never sit in user.finance_budgets, where a later
        # save of the user in the same request would persist it.
        Finance::Budget.new(user: user, period: plan["period"], amount: amount, alert_percent: alert,
          category: category || attrs[:category], project_id: attrs[:project_id]).status_on(today, month_start: book.month_start_day, tree: tree)
      }
      current = probe.call(nil)
      lines = plan["lines"]
      result = {method: plan["method"], currency: plan["currency"], book_currency: book.base_currency, period: plan["period"],
                from: current[:from].iso8601, to: current[:to].iso8601, amount: money(amount),
                current_period: {spent: money(current[:spent]), remaining: money(current[:remaining]), level: current[:level], missing_rates: current[:missing]},
                sources: SOURCE_KINDS.to_h { |kind| [kind, lines.count { |line| line.dig("source", "kind") == kind }] }}
      known = lines.select { |line| line["amount"] }
      case plan["method"]
      when "category", "envelope", "hybrid", "goal", "revenue_expense"
        if lines.any?
          rows = known.map { |line|
            actual = line["category"] ? probe.call(line["category"])[:spent] : BigDecimal(0)
            {label: line["label"], planned: BigDecimal(line["amount"]), actual: actual, kind: line["kind"]}
          }
          summary = BudgetEngine.category_budget_summary(rows, alert)
          result[:allocations] = summary[:allocations].map { |row| {label: row[:label], kind: row[:kind], planned: money(row[:planned]), actual: money(row[:actual]), remaining: money(row[:remaining]), status: row[:status]} }
          result[:totals] = {planned: money(summary[:total_planned]), actual: money(summary[:total_actual]), remaining: money(summary[:total_remaining]),
            unallocated: money(amount - summary[:total_planned]),
            savings: money(BudgetEngine.sum(rows.select { |r| r[:kind] == "savings" }.map { |r| r[:planned] })),
            spending: money(BudgetEngine.sum(rows.select { |r| r[:kind] == "spending" }.map { |r| r[:planned] }))}
        end
      when "percentage"
        rows = lines.filter_map { |line| line["percent"] && {label: line["label"], percent: BigDecimal(line["percent"])} }
        p = BudgetEngine.percentage_plan(amount, rows)
        result[:percentage] = {funding_base: money(p[:funding_base]), allocated_percent: p[:allocated_percent].to_s("F"),
          unallocated_percent: p[:unallocated_percent].to_s("F"), unallocated: money(p[:unallocated]), valid: p[:valid],
          allocations: p[:allocations].map { |row| {label: row[:label], percent: row[:percent].to_s("F"), planned: money(row[:planned])} }}
      when "zero_based"
        z = BudgetEngine.zero_based_summary(amount, known.map { |line| {label: line["label"], amount: BigDecimal(line["amount"]), kind: line["kind"]} })
        result[:zero_based] = {available: money(z[:available]), allocated: money(z[:allocated]), unallocated: money(z[:unallocated]),
          fully_allocated: z[:fully_allocated], by_kind: z[:by_kind].transform_values { |v| money(v) }}
      end
      if (goal = plan["goal"])
        g = BudgetEngine.goal_status(target: BigDecimal(goal["target_amount"]), current: BigDecimal(goal["contributed"] || "0"),
          as_of: today, target_date: goal["target_date"] && Date.iso8601(goal["target_date"]), frequency: goal["frequency"])
        result[:goal] = {target: money(g[:target]), current: money(g[:current]), remaining: money(g[:remaining]), achieved: g[:achieved],
                         progress_percent: (g[:progress_ratio] * 100).round(1).to_s("F"), periods_remaining: g[:periods_remaining],
                         required_contribution: g[:required_contribution] && money(g[:required_contribution])}.compact
      end
      if (forecast = plan["forecast"])
        r = BudgetEngine.revenue_expense_summary(forecast.to_h { |key, value| [key.to_sym, BigDecimal(value)] })
        result[:revenue_expense] = r.transform_values { |v| v.is_a?(BigDecimal) ? money(v) : v }
      end
      result
    end
  end
end
