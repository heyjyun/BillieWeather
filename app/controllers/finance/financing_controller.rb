module Finance
  # Financing Engine (docs/architecture/fixed-assets.md). Two modes:
  #
  # - Simulation: every calculator (Finance::Financing::*). Nothing is written except an explicitly saved
  #   FinancingScenario, which is never a real record (no balance, payment or transaction changes).
  # - Management: My Loans. `update_terms` creates or updates the LoanTerms row of one of the person's own
  #   liability accounts after a confirmation checkbox. It never creates transactions or payments and never
  #   initiates a payment anywhere.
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
      flash[:notice] = t("billie.financing_engine.loans.saved", name: @account.display_name)
      redirect_to finance_financing_path(engine_params(tool: "loans", account_id: @account.id))
    end

    private

    def framed? = params[:frame] == "1" || request.xhr?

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
      end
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
