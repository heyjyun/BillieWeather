module Finance
  # Recurring entries (周期记账): a template (any manual kind) plus a schedule. Due entries are posted
  # when the person presses "Post due entries" (or automatically for rules with auto-post when the
  # Transactions page opens); each date is posted once.
  class RecurringRulesController < BaseController
    before_action :load_rule, only: [:edit, :update, :destroy, :toggle]
    before_action :load_form_data, only: [:index, :new, :create, :edit, :update]
    helper_method :rule_json, :suggestion_json, :match_suggestion_json

    def index
      if request.format.json? && params[:history_for].present?
        rule = current_user.finance_recurring_rules.find(params[:history_for])
        dates = rule.transactions.live.where.not(recurring_on: nil).distinct.order(recurring_on: :desc).pluck(:recurring_on)
        return render json: {dates: dates}
      end
      @rules = filtered_rules.order(:paused, :next_on, :name).to_a
      @account_currencies = current_user.finance_bank_accounts.pluck(:id, :currency).to_h
      @due = @rules.sum { |rule| rule.due_dates(finance_today).count { |date| !current_user.finance_transactions.live.where(recurring_rule_id: rule.id, recurring_on: date).exists? } }
      @summary = RecurringSummary.new(current_user).call(period: params[:period] || "this_month", from: params[:from], to: params[:to])
      @suggestions = RecurringDetector.new(current_user).call
      @match_suggestions = RecurringMatcher.new(current_user).suggestions
      @asset_sources = Finance::FixedAssetCashFlow.where(user_id: current_user.id, recurring_rule_id: @rules.map(&:id)).index_by(&:recurring_rule_id)
      respond_to do |format|
        format.html
        format.json do
          render json: {
            rules: @rules.map { |rule| rule_json(rule, asset_source: @asset_sources[rule.id]) },
            summary: @summary,
            suggestions: @suggestions.map { |s| suggestion_json(s) },
            suggestions_count: @suggestions.size,
            match_suggestions: @match_suggestions.map { |s| match_suggestion_json(s) },
            match_suggestions_count: @match_suggestions.size
          }
        end
      end
    end

    def new
      @rule = current_user.finance_recurring_rules.new(name: params[:suggestion].to_s.first(60).presence, frequency: "monthly", interval: 1, start_on: finance_today, template: {"kind" => "expense"})
    end

    def create
      @rule = current_user.finance_recurring_rules.new(rule_params)
      if valid_template?(@rule) && @rule.save
        audit!("create", @rule, {}, audit_values(@rule, %w[name template frequency interval start_on end_on auto_post paused]))
        respond_to do |format|
          format.html { redirect_to finance_recurring_rules_path, notice: I18n.t("billie.ledger.recurring.saved", name: @rule.name) }
          format.json { render json: rule_json(@rule), status: :created }
        end
      else
        respond_to do |format|
          format.html { render :new, status: :unprocessable_entity }
          format.json { render json: {errors: @rule.errors.full_messages}, status: :unprocessable_entity }
        end
      end
    end

    def edit
    end

    def update
      case params[:occurrence_action]
      when "skip" then return skip_occurrence
      when "confirm" then return confirm_occurrence
      when "confirm_match", "reject_match" then return confirm_match
      when "unlink_match" then return unlink_match
      end
      before = audit_values(@rule, %w[name template frequency interval start_on end_on auto_post paused])
      @rule.assign_attributes(rule_params)
      @rule.next_on = @rule.start_on if @rule.start_on_changed? && !current_user.finance_transactions.where(recurring_rule_id: @rule.id).exists?
      if valid_template?(@rule) && @rule.save
        audit!("update", @rule, before, audit_values(@rule, %w[name template frequency interval start_on end_on auto_post paused]))
        respond_to do |format|
          format.html { redirect_to finance_recurring_rules_path, notice: I18n.t("billie.ledger.recurring.saved", name: @rule.name) }
          format.json { render json: rule_json(@rule) }
        end
      else
        respond_to do |format|
          format.html { render :edit, status: :unprocessable_entity }
          format.json { render json: {errors: @rule.errors.full_messages}, status: :unprocessable_entity }
        end
      end
    end

    def toggle
      before = {"paused" => @rule.paused}
      @rule.update!(paused: !@rule.paused)
      audit!("update", @rule, before, {"paused" => @rule.paused})
      respond_to do |format|
        format.html { redirect_to finance_recurring_rules_path }
        format.json { render json: rule_json(@rule) }
      end
    end

    def destroy
      before = audit_values(@rule, %w[name template frequency interval start_on end_on])
      @rule.destroy!
      audit!("delete", @rule, before, {})
      respond_to do |format|
        format.html { redirect_to finance_recurring_rules_path, notice: I18n.t("billie.ledger.recurring.deleted", name: @rule.name) }
        format.json { head :no_content }
      end
    end

    def post_due
      result = RecurringPoster.call(user: current_user, today: finance_today)
      flash[:alert] = result[:failed].map { |name, codes| "#{name}: #{ledger_errors(codes)}" }.join(" ") if result[:failed].any?
      respond_to do |format|
        format.html { redirect_to finance_recurring_rules_path, notice: I18n.t("billie.ledger.recurring.posted", count: result[:posted]) }
        format.json { render json: {posted: result[:posted], failed: result[:failed].map { |name, codes| {name: name, errors: ledger_errors(codes)} }} }
      end
    end

    private

    # Not a dedicated route (config/routes.rb is claimed by another session as of 2026-12-02 — see
    # docs/architecture/recurring-bills-redesign.md). PATCH .../:id with occurrence_action=skip|confirm
    # reuses the existing `update` route instead of adding new member routes; switch to real routes
    # (POST .../:id/skip, POST .../:id/confirm) once that claim releases.
    def skip_occurrence
      date = @rule.upcoming(1, from: @rule.next_on || @rule.start_on).first unless @rule.paused
      before = {"next_on" => @rule.next_on}
      if date
        @rule.update_columns(next_on: Domain.next_occurrence(@rule.start_on, date, @rule.frequency, @rule.interval), updated_at: Time.current)
        audit!("update", @rule, before, {"next_on" => @rule.next_on, "skipped" => date.iso8601})
      end
      respond_to do |format|
        format.html { redirect_to finance_recurring_rules_path }
        format.json { render json: rule_json(@rule.reload) }
      end
    end

    def confirm_occurrence
      date = @rule.due_dates(finance_today).first
      unless date
        respond_to do |format|
          format.html { redirect_to finance_recurring_rules_path, alert: I18n.t("billie.ledger.recurring.nothing_due") }
          format.json { render json: {errors: ["nothing_due"]}, status: :unprocessable_entity }
        end
        return
      end
      result = RecurringPoster.call(user: current_user, today: finance_today, rules: [@rule], only_on: date)
      respond_to do |format|
        if result[:failed].any?
          format.html { redirect_to finance_recurring_rules_path, alert: ledger_errors(result[:failed].first.last) }
          format.json { render json: {errors: result[:failed].first.last}, status: :unprocessable_entity }
        else
          format.html { redirect_to finance_recurring_rules_path, notice: I18n.t("billie.ledger.recurring.posted", count: result[:posted]) }
          format.json { render json: rule_json(@rule.reload) }
        end
      end
    end

    # Confirms a Finance::RecurringMatcher suggestion: links the chosen transaction instead of posting a
    # new one. Re-evaluates rather than trusting the client's date/transaction_id blindly, so a stale
    # suggestion (the transaction got reconciled or deleted elsewhere since the page loaded) fails cleanly.
    def confirm_match
      date = begin
        Date.iso8601(params[:date].to_s)
      rescue ArgumentError, TypeError
        nil
      end
      primary_id = Integer(params[:transaction_id].to_s, 10, exception: false)
      companion_values = params.fetch(:partial_with_ids, [])
      companions = companion_values.map { |id| Integer(id.to_s, 10, exception: false) } if companion_values.is_a?(Array)
      unless date && primary_id && companions && companions.size < RecurringMatcher::COMBINATION_SIZE &&
          companions.all? && RecurringMatcher.new(current_user).review!(@rule, date, primary_id, companions, reject: params[:occurrence_action] == "reject_match")
        respond_to do |format|
          format.html { redirect_to finance_recurring_rules_path, alert: I18n.t("billie.ledger.recurring.nothing_due") }
          format.json { render json: {errors: ["match_not_found"]}, status: :unprocessable_entity }
        end
        return
      end
      respond_to do |format|
        format.html { redirect_to finance_recurring_rules_path, notice: I18n.t("billie.ledger.recurring.saved", name: @rule.name) }
        format.json { render json: rule_json(@rule.reload) }
      end
    end

    # Undoes a confirmed (or auto-linked) smart match: unlinks the transaction so it posts or matches
    # again normally, and — because this is the person actively saying "that wasn't a match" rather than
    # a stale link self-healing — revokes the learning evidence it had contributed (Finance::RecurringMatcher#unlink!).
    def unlink_match
      date = begin
        Date.iso8601(params[:date].to_s)
      rescue ArgumentError, TypeError
        nil
      end
      transaction = date && current_user.finance_transactions.find_by(recurring_rule_id: @rule.id, recurring_on: date)
      unless transaction
        respond_to do |format|
          format.html { redirect_to finance_recurring_rules_path, alert: I18n.t("billie.ledger.recurring.nothing_due") }
          format.json { render json: {errors: ["match_not_found"]}, status: :unprocessable_entity }
        end
        return
      end
      RecurringMatcher.new(current_user).unlink!(transaction, source: "user_correction")
      respond_to do |format|
        format.html { redirect_to finance_recurring_rules_path, notice: I18n.t("billie.ledger.recurring.saved", name: @rule.name) }
        format.json { render json: rule_json(@rule.reload) }
      end
    end

    def load_rule
      @rule = current_user.finance_recurring_rules.find(params[:id])
    end

    def load_form_data
      @accounts = current_user.finance_bank_accounts.active.ordered.to_a
      @tree = CategoryTree.new(current_user)
      @projects = current_user.finance_projects.active.ordered.to_a
    end

    def filtered_rules
      scope = current_user.finance_recurring_rules
      case params[:direction].presence
      when "income", "expense", "transfer" then scope = scope.where("template ->> 'kind' = ?", params[:direction])
      end
      scope = scope.where("template ->> 'category' = ?", params[:category]) if params[:category].present?
      scope = scope.where("template ->> 'account_id' = ?", params[:account_id]) if params[:account_id].present?
      scope = scope.where(frequency: params[:frequency]) if params[:frequency].present?
      case params[:status].presence
      when "active" then scope = scope.where(paused: false).where("end_on IS NULL OR end_on >= ?", finance_today)
      when "paused" then scope = scope.where(paused: true)
      when "ended" then scope = scope.where(paused: false).where("end_on IS NOT NULL AND end_on < ?", finance_today)
      end
      scope = scope.where("template ->> 'personal_or_business' = ?", params[:personal_or_business]) if params[:personal_or_business].present?
      if params[:tag].is_a?(String) && params[:tag].present?
        scope = scope.where("template ->> 'tag_names' ILIKE ?", "%#{ActiveRecord::Base.sanitize_sql_like(params[:tag])}%")
      end
      if params[:currency].present?
        account_ids = current_user.finance_bank_accounts.where(currency: params[:currency]).pluck(:id).map(&:to_s)
        scope = scope.where("template ->> 'account_id' = ANY (ARRAY[?]::text[])", account_ids)
      end
      scope = scope.where(next_on: params[:date_from]..) if params[:date_from].present?
      scope = scope.where(next_on: ..params[:date_to]) if params[:date_to].present?
      if (min = decimal_param(params[:amount_min]))
        scope = scope.where("NULLIF(template ->> 'amount', '')::numeric >= ?", min)
      end
      if (max = decimal_param(params[:amount_max]))
        scope = scope.where("NULLIF(template ->> 'amount', '')::numeric <= ?", max)
      end
      scope
    end

    def decimal_param(value)
      return nil if value.blank?
      parsed = BigDecimal(value.to_s, exception: false)
      parsed&.finite? ? parsed : nil
    end

    def rule_params
      permitted = params.require(:recurring_rule).permit(:name, :frequency, :interval, :start_on, :end_on, :auto_post,
        template: %i[kind amount account_id to_account_id category tag_names merchant_name project_id note description
          destination_amount fee amount_kind estimated_min estimated_max recording_method personal_or_business occurrences_limit])
      template = permitted.delete(:template).to_h.compact_blank
      permitted.merge(template: template, end_on: permitted[:end_on].presence)
    end

    # The template must make a valid entry (same checks as the manual form), so posting cannot fail later.
    def valid_template?(rule)
      t = rule.template.symbolize_keys
      account = current_user.finance_bank_accounts.find_by(id: t[:account_id])
      to = current_user.finance_bank_accounts.find_by(id: t[:to_account_id])
      tree = CategoryTree.new(current_user)
      unknown_amount = t[:amount_kind].to_s == "unknown"
      codes = Domain.entry_problems(kind: t[:kind].to_s, amount: unknown_amount ? "0.01" : t[:amount], occurred_on: rule.start_on || finance_today,
        account_id: account&.id, to_account_id: (t[:kind] == "transfer") ? to&.id : nil, category_kind: t[:category].present? ? tree.kind_of(t[:category]) : nil)
      codes.delete("amount_zero") if unknown_amount
      codes << "kind_invalid" unless %w[expense income transfer].include?(t[:kind].to_s)
      codes << "amount_kind_invalid" if t[:amount_kind].present? && !RecurringRule::AMOUNT_KINDS.include?(t[:amount_kind].to_s)
      codes << "recording_method_invalid" if t[:recording_method].present? && !RecurringRule::RECORDING_METHODS.include?(t[:recording_method].to_s)
      codes << "occurrences_limit_invalid" if t[:occurrences_limit].present? && !t[:occurrences_limit].to_s.match?(/\A[1-9]\d*\z/)
      if unknown_amount && !%w[confirm_before_recording forecast_only].include?(t[:recording_method].to_s)
        codes << "recording_method_required_for_unknown_amount"
      end
      if t[:kind].to_s == "transfer" && account && to && account.currency != to.currency
        value = t[:destination_amount].presence && BigDecimal(t[:destination_amount].to_s, exception: false)
        codes << "destination_amount_required" unless value&.finite? && value.positive?
      end
      return true if codes.empty?
      rule.errors.add(:base, ledger_errors(codes))
      false
    end

    def rule_json(rule, asset_source: :lookup)
      @last_match_dates ||= current_user.finance_transactions.where(id: RecurringMatchMember.where(user_id: current_user.id).select(:transaction_id))
        .where.not(recurring_rule_id: nil).group(:recurring_rule_id).maximum(:recurring_on)
      @account_currencies ||= current_user.finance_bank_accounts.pluck(:id, :currency).to_h
      t = rule.template
      asset_source = Finance::FixedAssetCashFlow.find_by(user_id: current_user.id, recurring_rule_id: rule.id) if asset_source == :lookup
      {id: rule.id, uuid: rule.uuid, name: rule.name, kind: t["kind"], category: t["category"], tag_names: t["tag_names"],
       merchant_name: t["merchant_name"], account_id: t["account_id"], to_account_id: t["to_account_id"],
       currency: @account_currencies[t["account_id"].to_i], amount: t["amount"], destination_amount: t["destination_amount"], fee: t["fee"], amount_kind: rule.amount_kind,
       estimated_min: t["estimated_min"], estimated_max: t["estimated_max"], recording_method: rule.recording_method,
       personal_or_business: t["personal_or_business"], note: t["note"], description: t["description"],
       frequency: rule.frequency, interval: rule.interval, start_on: rule.start_on, end_on: rule.end_on,
       next_on: rule.next_on, paused: rule.paused, schedule_status: rule.schedule_status(finance_today), auto_post: rule.auto_post,
       upcoming: rule.upcoming(3, from: finance_today), fixed_asset_cash_flow_id: asset_source&.id,
       last_match_on: @last_match_dates[rule.id], occurrences_limit: rule.occurrence_limit, occurrences_posted: rule.occurrence_limit ? rule.occurrences_posted : nil,
       loan_payment: loan_payment_json(rule)}
    end

    # A loan repayment rule's next occurrence as the Financing Engine allocates it (Financing::LoanPayments): status ok
    # with principal / interest / fees / escrow, or incomplete (interest unknown: "mark as paid" is refused and the
    # payment is recorded on the Financing page), or nil for any other rule. Clients display it; they never split.
    def loan_payment_json(rule)
      loans = (@loan_payments ||= Financing::LoanPayments.new(current_user, today: finance_today))
      loan = loans.loan_for_rule(rule)
      return nil unless loan
      date = rule.due_dates(finance_today).first || rule.upcoming(1, from: finance_today).first
      split = date && loans.scheduled_split(rule, date)
      parts = split&.ok? ? split.value : nil
      {loan_account_id: loan.id, date: date, status: split ? split.status : :incomplete, basis: parts&.basis,
       principal: parts&.principal&.to_s("F"), interest: parts&.interest&.to_s("F"), fees: parts&.fees&.to_s("F"),
       escrow: parts&.escrow&.to_s("F"), day_count: loans.servicing(rule)["day_count"],
       financing_url: finance_financing_path(tool: "loans", account_id: loan.id)}
    end

    def suggestion_json(suggestion)
      {signature: suggestion.signature, dismiss_key: suggestion.dismiss_key, name: suggestion.name, kind: suggestion.kind,
       category: suggestion.category, account_id: suggestion.account_id, estimated_amount: suggestion.estimated_amount,
       amount_range: suggestion.amount_range, frequency: suggestion.frequency, interval: suggestion.interval,
       next_expected_date: suggestion.next_expected_date, confidence: suggestion.confidence,
       supporting_transaction_ids: suggestion.supporting_transaction_ids}
    end

    def match_suggestion_json(suggestion)
      {signature: suggestion.signature, dismiss_key: suggestion.dismiss_key, rule_id: suggestion.rule_id, rule_name: suggestion.rule_name,
       date: suggestion.date, transaction_id: suggestion.transaction_id, transaction_label: suggestion.transaction_label,
       transaction_amount: suggestion.transaction_amount, currency: suggestion.currency, confidence: suggestion.confidence,
       alternative_count: suggestion.alternative_count, partial_with_ids: suggestion.partial_with_ids, combined_amount: suggestion.combined_amount}
    end
  end
end
