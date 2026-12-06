module Finance
  # Financing Engine (docs/architecture/fixed-assets.md). Two modes:
  #
  # - Simulation: every calculator (Finance::Financing::*). Nothing is written except an explicitly saved
  #   FinancingScenario, which is never a real record (no balance, payment or transaction changes).
  # - Management: My Loans. `update_terms` creates or updates the LoanTerms row of one of the person's own
  #   liability accounts after a confirmation checkbox. It never creates transactions or payments and never
  #   initiates a payment anywhere.
  #   `create_repayment` records an actual repayment the person made, split into principal (transfer to the loan)
  #   and interest / fees / escrow (expenses), only after a confirmation (Financing::RepaymentRecorder);
  #   `split_repayment` splits an existing full-payment transfer; `undo_repayment` reverses either;
  #   `create_recurring` creates the loan's one recurring payment rule (Financing::LoanRecurringSync).
  #   None of them moves money anywhere: they record what already happened (docs/handoff/fixed-assets/REPAYMENTS.md).
  #
  # The Fixed Assets page loads the engine into a <dialog> (frame=1 or XHR -> the `_engine` fragment without
  # layout, public/financing-engine.js); without JavaScript it is a normal page. Every lookup goes through
  # current_user, so another person's asset, account or scenario id is a 404.
  class FinancingController < BaseController
    TOOLS = (FinancingScenario::TOOLS + ["loans"]).freeze
    SIMULATION_TOOLS = FinancingScenario::TOOLS
    FREQUENCIES = Financing::Frequency::PERIODS_PER_YEAR.keys.map(&:to_s).freeze

    FIELDS = {
      "calculator" => %w[principal annual_rate periods frequency balloon],
      "amortization" => %w[principal annual_rate periods payment frequency first_payment_on interest_only_periods balloon extra_recurring],
      "early_payoff" => %w[principal annual_rate periods payment frequency first_payment_on extra_recurring extra_one_time_amount extra_one_time_period prepayment_penalty_percent],
      "installments" => %w[amount count frequency first_on annual_rate fixed_fee_per_period upfront_fee],
      "refinance" => %w[current_balance current_annual_rate current_remaining_periods current_payment frequency first_payment_on proposed_annual_rate proposed_periods closing_costs fees],
      "affordability" => %w[monthly_income monthly_obligations proposed_payment monthly_essential_expenses]
    }.freeze
    OFFER_FIELDS = %w[name principal annual_rate periods frequency upfront_fees periodic_fee].freeze
    MAX_OFFERS = 3
    KINDS = {
      "annual_rate" => :rate, "current_annual_rate" => :rate, "proposed_annual_rate" => :rate, "prepayment_penalty_percent" => :rate,
      "periods" => :integer, "interest_only_periods" => :integer, "extra_one_time_period" => :integer, "count" => :integer,
      "current_remaining_periods" => :integer, "proposed_periods" => :integer,
      "first_payment_on" => :date, "first_on" => :date, "frequency" => :frequency, "name" => :text
    }.freeze
    TERM_MONEY = %w[original_principal scheduled_payment balloon_amount fees].freeze
    TERM_RATES = %w[contractual_rate apr].freeze
    TERM_INTEGERS = %w[term_months interest_only_months].freeze
    TERM_DATES = %w[origination_on maturity_on next_payment_on].freeze
    TERM_TEXT = %w[lender loan_type rate_type payment_frequency prepayment_terms collateral status note].freeze
    TERM_FIELDS = (TERM_TEXT + TERM_MONEY + TERM_RATES + TERM_INTEGERS + TERM_DATES).freeze
    SCHEDULE_PREVIEW_ROWS = 24
    REPAYMENT_FIELDS = %w[from_account_id booked_on payment payment_type day_count interest fees escrow estimated_interest client_key note].freeze

    helper_method :framed?, :financing_field_kind, :engine_params

    def show
      load_context
      @tool = params[:tool].presence_in(TOOLS) || (@account ? "loans" : "calculator")
      @inputs = default_inputs(@tool)
      if params[:scenario].present?
        scenario = current_user_scenarios.find(params[:scenario])
        @tool = scenario.tool
        @inputs = default_inputs(@tool).merge(scenario.inputs.to_h.slice(*input_keys(@tool)))
        @loaded_scenario = scenario
      end
      render_engine
    end

    def calculate
      load_context
      @tool = params[:tool].presence_in(SIMULATION_TOOLS) || "calculator"
      @inputs = submitted_inputs(@tool)
      @result = run(@tool, @inputs)
      render_engine
    end

    def create_scenario
      load_context
      @tool = params[:tool].presence_in(SIMULATION_TOOLS)
      return head(:unprocessable_entity) unless @tool
      inputs = submitted_inputs(@tool)
      scenario = FinancingScenario.new(user: current_user, name: params[:name], tool: @tool, inputs: inputs,
        fixed_asset_id: @asset&.id, bank_account_id: @account&.id)
      if scenario.save
        flash[:notice] = t("billie.financing_engine.scenarios.saved", name: scenario.name)
        redirect_to finance_financing_path(engine_params(tool: @tool, scenario: scenario.id))
      else
        @inputs = inputs
        @scenario_error = scenario.errors.full_messages.to_sentence
        render_engine(status: :unprocessable_entity)
      end
    end

    def destroy_scenario
      scenario = current_user_scenarios.find(params[:id])
      scenario.destroy!
      load_context
      flash[:notice] = t("billie.financing_engine.scenarios.deleted", name: scenario.name)
      redirect_to finance_financing_path(engine_params(tool: params[:tool].presence_in(SIMULATION_TOOLS) || scenario.tool))
    end

    def update_terms
      @account = loan_account!(params[:account_id])
      @asset = params[:asset_id].present? ? current_user.finance_fixed_assets.find(params[:asset_id]) : nil
      @tool = "loans"
      @inputs = {}
      terms = LoanTerms.find_or_initialize_by(user_id: current_user.id, bank_account_id: @account.id)
      creating = terms.new_record?
      before = creating ? {} : audit_values(terms, TERM_FIELDS)
      attributes, invalid = term_attributes
      terms.assign_attributes(attributes)
      terms.status ||= "active"
      valid = terms.valid?
      invalid.each { |field| terms.errors.add(field.to_sym, :invalid) }

      if params[:confirm] != "1"
        @terms_errors = {@account.id => t("billie.financing_engine.loans.confirm_required")}
        @terms_drafts = {@account.id => terms}
        return render_engine(status: :unprocessable_entity)
      end
      if invalid.any? || !valid
        @terms_errors = {@account.id => terms.errors.full_messages.to_sentence}
        @terms_drafts = {@account.id => terms}
        return render_engine(status: :unprocessable_entity)
      end

      terms.save!
      audit!(creating ? "create" : "update", terms, before, audit_values(terms, TERM_FIELDS), summary: @account.display_name)
      loan_payments.sync_rule_amount!(@account)
      flash[:notice] = t("billie.financing_engine.loans.saved", name: @account.display_name)
      redirect_to finance_financing_path(engine_params(tool: "loans", account_id: @account.id))
    end

    # Record repayment (Management). commit=preview (or no confirmation) re-renders the editable split preview;
    # commit=record with confirm=1 writes it through RepaymentRecorder.
    def create_repayment
      prepare_loan_action
      draft = repayment_inputs
      recorder = Financing::RepaymentRecorder.new(current_user)
      if params[:commit] != "record" || params[:confirm] != "1"
        @repayment_drafts = {@account.id => draft}
        @repayment_errors = {@account.id => t("billie.financing_engine.repayments.errors.confirm_required")} if params[:commit] == "record"
        return render_engine(status: (params[:commit] == "record") ? :unprocessable_entity : :ok)
      end
      result = recorder.record(loan_account_id: @account.id, from_account_id: draft["from_account_id"], booked_on: draft["booked_on"],
        payment: amount_param(draft["payment"]), interest: amount_param(draft["interest"]), fees: amount_param(draft["fees"]),
        escrow: amount_param(draft["escrow"]), estimated_interest: draft["estimated_interest"], client_key: draft["client_key"], note: draft["note"],
        payment_type: draft["payment_type"].presence || "regular", day_count: draft["day_count"].presence)
      flash[:notice] = result.replayed ? t("billie.financing_engine.repayments.replayed") : t("billie.financing_engine.repayments.saved", name: @account.display_name)
      redirect_to finance_financing_path(engine_params(tool: "loans", account_id: @account.id))
    rescue Ledger::Invalid => error
      @repayment_drafts = {@account.id => draft}
      @repayment_errors = {@account.id => repayment_error(error.codes)}
      render_engine(status: :unprocessable_entity)
    end

    # Split an existing full-payment transfer into principal + interest (+ fees). Needs confirm=1.
    def split_repayment
      prepare_loan_action
      raw = params[:split].respond_to?(:to_unsafe_h) ? params[:split].to_unsafe_h : {}
      Financing::RepaymentRecorder.new(current_user).split_existing(transaction_id: raw["transaction_id"], interest: amount_param(raw["interest"].to_s.first(40)),
        fees: amount_param(raw["fees"].to_s.first(40)), client_key: raw["client_key"].to_s.first(80), confirmed: params[:confirm] == "1")
      flash[:notice] = t("billie.financing_engine.repayments.split_saved", name: @account.display_name)
      redirect_to finance_financing_path(engine_params(tool: "loans", account_id: @account.id))
    rescue Ledger::Invalid => error
      @split_errors = {@account.id => repayment_error(error.codes)}
      render_engine(status: :unprocessable_entity)
    end

    def undo_repayment
      prepare_loan_action
      Financing::RepaymentRecorder.new(current_user).undo(params[:event_id])
      flash[:notice] = t("billie.financing_engine.repayments.undone_notice")
      redirect_to finance_financing_path(engine_params(tool: "loans", account_id: @account.id))
    rescue Ledger::Invalid => error
      @repayment_errors = {@account.id => repayment_error(error.codes)}
      render_engine(status: :unprocessable_entity)
    end

    # Allocates a pending repayment (split now / principal-only), atomically (RepaymentRecorder#allocate_deferred).
    def allocate_pending
      prepare_loan_action
      raw = params[:allocation].respond_to?(:to_unsafe_h) ? params[:allocation].to_unsafe_h : {}
      principal_only = raw["payment_type"] == "principal_only"
      Financing::RepaymentRecorder.new(current_user).allocate_deferred(event_id: params[:event_id], confirmed: params[:confirm] == "1",
        interest: (principal_only ? nil : amount_param(raw["interest"].to_s.first(40))), fees: amount_param(raw["fees"].to_s.first(40)),
        escrow: amount_param(raw["escrow"].to_s.first(40)), payment_type: (principal_only ? "principal_only" : "regular"),
        client_key: raw["client_key"].to_s.first(80))
      flash[:notice] = t("billie.financing_engine.pending.allocated", name: @account.display_name)
      redirect_to finance_financing_path(engine_params(tool: "loans", account_id: @account.id, anchor: "repayment-history-#{@account.id}"))
    rescue Ledger::Invalid => error
      @repayment_errors = {@account.id => repayment_error(error.codes)}
      render_engine(status: :unprocessable_entity)
    end

    # Confirms a recorded repayment's figures as actual or verified against the lender's statement; or restates them
    # with the actual figures (restate=1), which replaces an estimate atomically.
    def confirm_repayment
      prepare_loan_action
      recorder = Financing::RepaymentRecorder.new(current_user)
      raw = params[:confirmation].respond_to?(:to_unsafe_h) ? params[:confirmation].to_unsafe_h : {}
      if params[:restate] == "1"
        recorder.restate(event_id: params[:event_id], confirmed: params[:confirm] == "1", interest: amount_param(raw["interest"].to_s.first(40)),
          fees: amount_param(raw["fees"].to_s.first(40)).presence, escrow: amount_param(raw["escrow"].to_s.first(40)).presence,
          client_key: raw["client_key"].to_s.first(80))
      else
        recorder.confirm!(event_id: params[:event_id], level: raw["level"].to_s, statement_on: raw["statement_on"].to_s.first(10).presence,
          reference: raw["reference"].to_s.first(100))
      end
      flash[:notice] = t("billie.financing_engine.certainty.saved")
      redirect_to finance_financing_path(engine_params(tool: "loans", account_id: @account.id, anchor: "repayment-history-#{@account.id}"))
    rescue Ledger::Invalid => error
      @repayment_errors = {@account.id => repayment_error(error.codes)}
      render_engine(status: :unprocessable_entity)
    end

    # Reconciles a recorded repayment with the one bank statement row showing the whole payment (confirm=1), or reverses
    # that reconciliation (undo=1). Financing::RepaymentReconciliation over the ledger's settlement mechanism.
    def reconcile_repayment
      prepare_loan_action
      reconciliation = Financing::RepaymentReconciliation.new(current_user)
      if params[:undo] == "1"
        reconciliation.unreconcile!(event_id: params[:event_id])
        flash[:notice] = t("billie.financing_engine.reconciliation.undone")
      else
        reconciliation.reconcile!(event_id: params[:event_id], row_id: params[:row_id], confirmed: params[:confirm] == "1")
        flash[:notice] = t("billie.financing_engine.reconciliation.saved")
      end
      redirect_to finance_financing_path(engine_params(tool: "loans", account_id: @account.id, anchor: "repayment-history-#{@account.id}"))
    rescue Ledger::Invalid => error
      @repayment_errors = {@account.id => repayment_error(error.codes)}
      render_engine(status: :unprocessable_entity)
    end

    # Creates the loan's one recurring repayment rule from its terms, after confirm=1.
    def create_recurring
      prepare_loan_action
      from = current_user.finance_bank_accounts.find_by(id: params[:from_account_id])
      sync = Financing::LoanRecurringSync.new(current_user)
      raw = params[:servicing].respond_to?(:to_unsafe_h) ? params[:servicing].to_unsafe_h : {}
      servicing = {"day_count" => raw["day_count"].to_s.first(20), "escrow" => amount_param(raw["escrow"].to_s.first(40)), "fees" => amount_param(raw["fees"].to_s.first(40))}
      rule = sync.create!(@account, @terms, from, confirmed: params[:confirm] == "1", servicing: servicing)
      flash[:notice] = t("billie.financing_engine.recurring.created", name: rule.name)
      redirect_to finance_financing_path(engine_params(tool: "loans", account_id: @account.id))
    rescue Financing::LoanRecurringSync::Refused => error
      @recurring_errors = {@account.id => t("billie.financing_engine.recurring.errors.#{error.code}", default: :"billie.financing_engine.recurring.errors.generic")}
      render_engine(status: :unprocessable_entity)
    end

    # Loan servicing (LoanServicing): day count, fees / escrow per payment. Needs confirm=1; audited; undoable.
    def update_servicing
      prepare_loan_action
      raise Ledger::Invalid, "confirm_required" unless params[:confirm] == "1"
      raw = params[:servicing].respond_to?(:to_unsafe_h) ? params[:servicing].to_unsafe_h : {}
      Financing::LoanServicing.new(current_user).update!(@account, day_count: raw["day_count"].to_s.first(20),
        fees: amount_param(raw["fees"].to_s.first(40)), escrow: amount_param(raw["escrow"].to_s.first(40)))
      flash[:notice] = t("billie.financing_engine.servicing.saved", name: @account.display_name)
      redirect_to finance_financing_path(engine_params(tool: "loans", account_id: @account.id, anchor: "servicing-#{@account.id}"))
    rescue Ledger::Invalid => error
      @servicing_errors = {@account.id => servicing_error(error.codes)}
      render_engine(status: :unprocessable_entity)
    end

    # Adds (effective_on + annual_rate) or removes (remove=1) one dated rate period. Needs confirm=1.
    def update_rate
      prepare_loan_action
      raise Ledger::Invalid, "confirm_required" unless params[:confirm] == "1"
      raw = params[:rate].respond_to?(:to_unsafe_h) ? params[:rate].to_unsafe_h : {}
      servicing = Financing::LoanServicing.new(current_user)
      if params[:remove] == "1"
        servicing.remove_rate!(@account, effective_on: raw["effective_on"].to_s.first(10))
      else
        servicing.add_rate!(@account, effective_on: raw["effective_on"].to_s.first(10), annual_rate: raw["annual_rate"].to_s.first(12), note: raw["note"].to_s.first(200))
      end
      flash[:notice] = t("billie.financing_engine.servicing.rate_saved", name: @account.display_name)
      redirect_to finance_financing_path(engine_params(tool: "loans", account_id: @account.id, anchor: "servicing-#{@account.id}"))
    rescue Ledger::Invalid => error
      @servicing_errors = {@account.id => servicing_error(error.codes)}
      render_engine(status: :unprocessable_entity)
    end

    def undo_servicing
      prepare_loan_action
      Financing::LoanServicing.new(current_user).undo!(params[:event_id])
      flash[:notice] = t("billie.financing_engine.servicing.undone")
      redirect_to finance_financing_path(engine_params(tool: "loans", account_id: @account.id, anchor: "servicing-#{@account.id}"))
    rescue Ledger::Invalid => error
      @servicing_errors = {@account.id => servicing_error(error.codes)}
      render_engine(status: :unprocessable_entity)
    end

    private

    def servicing_error(codes)
      Array(codes).map { |code| t("billie.financing_engine.servicing.errors.#{code}", default: :"billie.financing_engine.servicing.errors.generic") }.uniq.to_sentence
    end

    def prepare_loan_action
      @account = loan_account!(params[:account_id])
      @asset = params[:asset_id].present? ? current_user.finance_fixed_assets.find(params[:asset_id]) : nil
      @tool = "loans"
      @inputs = {}
      @terms = LoanTerms.find_by(user_id: current_user.id, bank_account_id: @account.id)
      balance = BankAccount.balances_for(current_user)[@account.id]
      @outstanding = balance && -balance.to_d
    end

    def repayment_inputs
      raw = params[:repayment].respond_to?(:to_unsafe_h) ? params[:repayment].to_unsafe_h : {}
      REPAYMENT_FIELDS.to_h { |field| [field, raw[field].to_s.strip.first((field == "note") ? 500 : 80)] }
    end

    def repayment_error(codes)
      Array(codes).map { |code|
        t("billie.financing_engine.repayments.errors.#{code}", default: [:"billie.ledger.errors.#{code}", :"billie.financing_engine.repayments.errors.generic"])
      }.uniq.to_sentence
    end

    # The Record repayment form of one loan: the person's draft (after a preview or a refusal) or defaults from the
    # terms, plus RepaymentSplit on those figures (interest blank -> estimated from the terms, or incomplete).
    def repayment_form(account, terms, owed)
      draft = (@repayment_drafts || {})[account.id]
      inputs = draft || {"booked_on" => finance_today.iso8601, "payment" => terms&.scheduled_payment&.then { |v| v.to_s("F").sub(/\.0\z/, "") },
                         "from_account_id" => paying_accounts(account).first&.id&.to_s}
      inputs = inputs.merge("client_key" => SecureRandom.uuid) if inputs["client_key"].blank?
      # Defaults from the loan's servicing profile (day count; fees / escrow collected with every payment).
      profile = loan_payments.profile_for(account)
      inputs = inputs.merge("day_count" => profile.day_count) if inputs["day_count"].blank?
      unless draft
        inputs = inputs.merge("fees" => profile.fees&.to_s("F"), "escrow" => profile.escrow&.to_s("F"))
      end
      inputs = inputs.merge("payment_type" => "regular") if inputs["payment_type"].blank?
      on = date_or_nil(inputs["booked_on"]) || finance_today
      principal_only = inputs["payment_type"] == "principal_only"
      # A principal-only payment has no interest to estimate: a blank interest stays blank (none is booked).
      estimate = if principal_only then Financing::Result.incomplete([:interest])
      else Financing::RepaymentSplit.estimated_interest(terms: terms, owed: loan_payments.owed_before(account, on), day_count: inputs["day_count"],
        period_start: loan_payments.period_start(account, on, terms: terms), on: on, servicing: profile)
      end
      estimated_interest = estimate.ok? ? estimate.value : nil
      # A blank interest field takes the estimate (shown as Estimated); a typed one is the person's.
      interest = inputs["interest"].presence
      if interest.nil? && estimated_interest
        interest = estimated_interest.to_s("F")
        inputs = inputs.merge("interest" => interest)
      end
      inputs = inputs.merge("estimated_interest" => estimated_interest&.to_s("F"))
      split = if inputs["payment"].present?
        loan_payments.split(loan: account, payment: money_or_nil(inputs["payment"]), on: on, interest: money_or_nil(interest),
          fees: money_or_nil(inputs["fees"]), escrow: money_or_nil(inputs["escrow"]), payment_type: inputs["payment_type"], day_count: inputs["day_count"])
      end
      basis = if interest.nil? && principal_only then :principal_only
      elsif interest.nil? then :incomplete
      elsif estimated_interest && money_or_nil(interest) == estimated_interest then :schedule
      else :stated
      end
      {inputs: inputs, split: split, basis: basis, estimate_status: estimate.status, error: (@repayment_errors || {})[account.id]}
    rescue Financing::Decimals::InvalidNumber
      {inputs: inputs, split: nil, basis: :stated, estimate_status: :unsupported, error: (@repayment_errors || {})[account.id]}
    end

    # A typed amount in any accepted notation (1,234.56 / 1.234,56) as BigDecimal; unparseable text is passed on
    # as is so the recorder refuses it with its own field code.
    def amount_param(text)
      value = FixedAssets::Input.money(text)
      value.is_a?(BigDecimal) ? value : text.to_s.strip.presence
    end

    def date_or_nil(text)
      value = FixedAssets::Input.date(text)
      value.is_a?(Date) ? value : nil
    end

    def money_or_nil(text)
      value = FixedAssets::Input.money(text)
      value.is_a?(BigDecimal) ? value : nil
    end

    def paying_accounts(loan)
      @bank_accounts.reject { |account| account.id == loan.id || account.archived? || account.currency != loan.currency }
        .sort_by { |account| [Finance::CashFlowForecast::LIQUID_TYPES.include?(account.account_type) ? 0 : 1, account.liability? ? 1 : 0] }
    end

    def framed? = params[:frame] == "1" || request.xhr?

    def loan_payments = (@loan_payments ||= Financing::LoanPayments.new(current_user, today: finance_today))

    def financing_field_kind(field) = KINDS.fetch(field, :money)

    def render_engine(status: :ok)
      @currency = @account&.currency.presence || @asset&.currency.presence || @profile&.currency.presence || "USD"
      @scenarios = current_user_scenarios.order(updated_at: :desc).limit(20).to_a
      load_loans if @tool == "loans"
      if framed?
        @frame_notice = flash[:notice]
        flash.discard
        render partial: "finance/financing/engine", status: status, layout: false
      else
        render :show, status: status
      end
    end

    def engine_params(**extra)
      {asset_id: @asset&.id, account_id: @account&.id, frame: (framed? ? 1 : nil)}.merge(extra).compact
    end

    def current_user_scenarios = FinancingScenario.where(user_id: current_user.id)

    def loan_account!(id)
      account = current_user.finance_bank_accounts.find(id)
      raise ActiveRecord::RecordNotFound unless account.liability?
      account
    end

    # Context: an asset (its first linked loan) or a loan account. Both are only ever the person's own.
    def load_context
      if params[:asset_id].present?
        @asset = current_user.finance_fixed_assets.find(params[:asset_id])
        link = @asset.liability_links.includes(:bank_account).order(:id).first
        @account = link&.bank_account
        @asset_link = link
      end
      @account = loan_account!(params[:account_id]) if params[:account_id].present?
      return unless @account
      @terms = LoanTerms.find_by(user_id: current_user.id, bank_account_id: @account.id)
      balance = BankAccount.balances_for(current_user)[@account.id]
      @outstanding = balance && -balance.to_d
    end

    def input_keys(tool)
      (tool == "comparison") ? ["offers"] : FIELDS.fetch(tool)
    end

    # Visible form defaults: monthly payments starting next month, prefilled from the loan in context.
    def default_inputs(tool)
      today = finance_today
      next_payment = (@terms&.next_payment_on || (today >> 1)).iso8601
      frequency = @terms&.payment_frequency || "monthly"
      remaining = remaining_periods
      rate = @terms&.contractual_rate
      owed = @outstanding&.positive? ? @outstanding : nil
      values = case tool
      when "calculator" then {"principal" => owed || @terms&.original_principal, "annual_rate" => rate, "periods" => remaining || @terms&.term_months, "frequency" => frequency}
      when "amortization" then {"principal" => owed, "annual_rate" => rate, "periods" => remaining, "payment" => (remaining ? nil : @terms&.scheduled_payment), "frequency" => frequency, "first_payment_on" => next_payment}
      when "early_payoff" then {"principal" => owed, "annual_rate" => rate, "periods" => remaining, "payment" => (remaining ? nil : @terms&.scheduled_payment), "frequency" => frequency, "first_payment_on" => next_payment}
      when "installments" then {"frequency" => "monthly", "first_on" => (today >> 1).iso8601}
      when "refinance" then {"current_balance" => owed, "current_annual_rate" => rate, "current_remaining_periods" => remaining, "current_payment" => @terms&.scheduled_payment, "frequency" => frequency, "first_payment_on" => next_payment}
      when "comparison" then {"offers" => Array.new(MAX_OFFERS) { |i| {"name" => t("billie.financing_engine.comparison.offer_default", number: i + 1), "frequency" => "monthly", "principal" => owed} }}
      else {}
      end
      deep_stringify(values)
    end

    def deep_stringify(value)
      case value
      when Hash then value.to_h { |k, v| [k.to_s, deep_stringify(v)] }.compact
      when Array then value.map { |v| deep_stringify(v) }
      when BigDecimal then value.to_s("F").sub(/\.0\z/, "")
      when nil then nil
      else value.to_s
      end
    end

    # Payments left between the next payment date and maturity (inclusive), from the loan's own terms.
    def remaining_periods
      return unless @terms&.maturity_on && @terms.next_payment_on
      frequency = Financing::Frequency.fetch(@terms.payment_frequency || "monthly")
      return unless frequency
      count = 0
      count += 1 while count < Financing::Amortization::MAX_PERIODS && frequency.date_for(@terms.next_payment_on, count) <= @terms.maturity_on
      count.positive? ? count : nil
    end

    # Raw strings as typed (kept for redisplay and for scenarios); parsing happens in `run`.
    def submitted_inputs(tool)
      raw = params[:inputs].respond_to?(:to_unsafe_h) ? params[:inputs].to_unsafe_h : {}
      if tool == "comparison"
        offers = raw["offers"].is_a?(Hash) ? raw["offers"].sort_by { |k, _| k.to_i }.map(&:last) : Array(raw["offers"])
        offers = offers.first(MAX_OFFERS).select { |offer| offer.is_a?(Hash) }.map { |offer| OFFER_FIELDS.to_h { |f| [f, offer[f].to_s.strip.first(100)] }.reject { |_, v| v.empty? } }
        {"offers" => offers}
      else
        FIELDS.fetch(tool).to_h { |field| [field, raw[field].to_s.strip.first(40)] }.reject { |_, v| v.empty? }
      end
    end

    def parse(field, text)
      return nil if text.blank?
      case financing_field_kind(field)
      when :date then FixedAssets::Input.date(text)
      when :frequency then FREQUENCIES.include?(text) ? text : :invalid
      when :text then text
      when :integer
        number = FixedAssets::Input.money(text)
        (number.is_a?(BigDecimal) && number.frac.zero?) ? number.to_i : :invalid
      else FixedAssets::Input.money(text)
      end
    end

    def parsed(inputs, fields)
      values = fields.to_h { |field| [field.to_sym, parse(field, inputs[field])] }
      invalid = values.select { |_, value| value == :invalid }.keys
      [values, invalid]
    end

    # Returns {result:, invalid:} -- invalid inputs are reported before the core is called.
    def run(tool, inputs)
      if tool == "comparison"
        offers = []
        invalid = []
        Array(inputs["offers"]).each_with_index do |offer, index|
          next if (offer.keys - ["name", "frequency"]).empty?
          values, bad = parsed(offer, OFFER_FIELDS)
          invalid.concat(bad.map { |field| [index, field] })
          offers << values.merge(name: values[:name].presence || t("billie.financing_engine.comparison.offer_default", number: index + 1))
        end
        return {invalid: invalid.map { |index, field| [field, index] }} if invalid.any?
        return {result: Financing::Comparison.compare(offers: offers, first_payment_on: finance_today >> 1)}
      end

      v, invalid = parsed(inputs, FIELDS.fetch(tool))
      return {invalid: invalid.map { |field| [field, nil] }} if invalid.any?
      result = case tool
      when "calculator"
        level = Financing::Payment.level(principal: v[:principal], annual_rate: v[:annual_rate], periods: v[:periods], frequency: v[:frequency], balloon: v[:balloon] || 0)
        schedule = level.ok? ? Financing::Amortization.schedule(principal: v[:principal], annual_rate: v[:annual_rate], periods: v[:periods], frequency: v[:frequency], balloon: v[:balloon] || 0, first_payment_on: finance_today >> 1) : nil
        return {result: level, schedule: schedule}
      when "amortization"
        Financing::Amortization.schedule(principal: v[:principal], annual_rate: v[:annual_rate], frequency: v[:frequency], first_payment_on: v[:first_payment_on],
          periods: v[:periods], payment: v[:payment], interest_only_periods: v[:interest_only_periods] || 0, balloon: v[:balloon] || 0, extra_recurring: v[:extra_recurring] || 0)
      when "early_payoff"
        one_time = (v[:extra_one_time_amount] && v[:extra_one_time_period]) ? {v[:extra_one_time_period] => v[:extra_one_time_amount]} : {}
        if v[:extra_one_time_amount] && v[:extra_one_time_period].nil?
          return {result: Financing::Result.incomplete([:extra_one_time_period])}
        end
        Financing::EarlyPayoff.compare(principal: v[:principal], annual_rate: v[:annual_rate], frequency: v[:frequency], first_payment_on: v[:first_payment_on],
          periods: v[:periods], payment: v[:payment], extra_recurring: v[:extra_recurring] || 0, extra_one_time: one_time, prepayment_penalty_percent: v[:prepayment_penalty_percent])
      when "installments"
        Financing::Installments.plan(amount: v[:amount], count: v[:count], frequency: v[:frequency], first_on: v[:first_on],
          annual_rate: v[:annual_rate] || 0, fixed_fee_per_period: v[:fixed_fee_per_period] || 0, upfront_fee: v[:upfront_fee] || 0)
      when "refinance"
        Financing::Refinance.compare(
          current: {balance: v[:current_balance], annual_rate: v[:current_annual_rate], remaining_periods: v[:current_remaining_periods], payment: v[:current_payment], frequency: v[:frequency]},
          proposed: {annual_rate: v[:proposed_annual_rate], periods: v[:proposed_periods], closing_costs: v[:closing_costs], fees: v[:fees]},
          first_payment_on: v[:first_payment_on]
        )
      when "affordability"
        Financing::Affordability.assess(monthly_income: v[:monthly_income], monthly_obligations: v[:monthly_obligations],
          proposed_payment: v[:proposed_payment], monthly_essential_expenses: v[:monthly_essential_expenses])
      end
      {result: result}
    end

    # My Loans (Management): the person's liability accounts with terms, linked assets and progress.
    def load_loans
      balances = BankAccount.balances_for(current_user)
      accounts = @bank_accounts.select(&:liability?)
      terms = LoanTerms.where(user_id: current_user.id, bank_account_id: accounts.map(&:id)).index_by(&:bank_account_id)
      links = FixedAssetLiability.where(user_id: current_user.id, bank_account_id: accounts.map(&:id)).includes(:fixed_asset).group_by(&:bank_account_id)
      @loans = accounts.map do |account|
        balance = balances[account.id]
        owed = balance && -balance.to_d
        loan_terms = (@terms_drafts || {})[account.id] || terms[account.id]
        account_links = links[account.id] || []
        original = loan_terms&.original_principal || account_links.filter_map(&:original_principal).first
        progress = Financing::RepaymentProgress.for(original_principal: original, outstanding_principal: owed, on: finance_today,
          origination_on: loan_terms&.origination_on, maturity_on: loan_terms&.maturity_on)
        {account: account, owed: owed, terms: loan_terms, saved_terms: terms[account.id], assets: account_links.map(&:fixed_asset), progress: progress}
          .merge(repayment_context(account, terms[account.id], owed))
      end
    end

    # Record repayment / split / history / recurring rule of one loan (only the person's own records).
    def repayment_context(account, terms, owed)
      recorder = Financing::RepaymentRecorder.new(current_user)
      sync = Financing::LoanRecurringSync.new(current_user)
      rule = sync.rule_for(account)
      recurring_plan = if rule.nil? && (from = paying_accounts(account).first)
        begin
          sync.plan(account, terms, from)
        rescue Financing::LoanRecurringSync::Refused => error
          error.code
        end
      end
      # Earlier full-payment transfers into this loan (manual or posted by a recurring rule) that still count entirely as
      # principal, with the interest the terms give for their own date (Financing::LoanPayments, the one allocation source).
      splits = loan_payments.unallocated_payments(loan: account, limit: 5).map do |candidate|
        {transaction: candidate.transfer, amount: candidate.amount, estimated_interest: candidate.estimate,
         from_recurring: candidate.recurring_rule_id.present?}
      end
      reconciliation = Financing::RepaymentReconciliation.new(current_user)
      matches = reconciliation.candidates(account).index_by { |candidate| candidate.event.id }
      history = recorder.history(account, limit: 5)
      certainty = history.to_h { |item| [item[:event].id, recorder.certainty(item[:event])] }
      reconciled = recorder.history(account, limit: 5).to_h { |item| [item[:event].id, reconciliation.reconciled?(reconciliation.paying_entries(item[:event]))] }
      {repayment: repayment_form(account, terms, owed), paying_accounts: paying_accounts(account), history: recorder.history(account, limit: 5),
       bank_matches: matches, reconciled: reconciled, certainty: certainty, pending: recorder.pending(loan: account),
       servicing: ((account.account_type == "loan") ? loan_payments.profile_for(account) : nil),
       servicing_history: ((account.account_type == "loan") ? Financing::LoanServicing.new(current_user).history(account, limit: 5) : []),
       servicing_error: (@servicing_errors || {})[account.id],
       splits: splits, split_error: (@split_errors || {})[account.id], recurring_rule: rule, recurring_plan: recurring_plan,
       recurring_error: (@recurring_errors || {})[account.id]}
    end

    def term_attributes
      raw = params[:terms].respond_to?(:to_unsafe_h) ? params[:terms].to_unsafe_h : {}
      invalid = []
      attributes = {}
      TERM_TEXT.each { |field| attributes[field] = raw[field].to_s.strip.presence if raw.key?(field) }
      attributes["status"] ||= "active" if raw.key?("status")
      (TERM_MONEY + TERM_RATES).each do |field|
        next unless raw.key?(field)
        value = FixedAssets::Input.money(raw[field])
        (value == :invalid) ? invalid << field : attributes[field] = value
      end
      TERM_INTEGERS.each do |field|
        next unless raw.key?(field)
        value = FixedAssets::Input.money(raw[field])
        if value == :invalid || (value && !value.frac.zero?)
          invalid << field
        else
          attributes[field] = value&.to_i
        end
      end
      TERM_DATES.each do |field|
        next unless raw.key?(field)
        value = FixedAssets::Input.date(raw[field])
        (value == :invalid) ? invalid << field : attributes[field] = value
      end
      [attributes, invalid]
    end
  end
end
