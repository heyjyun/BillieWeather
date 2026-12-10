module Finance
  # Accounts (账户): every account with its balance (opening balance + live entries), grouped by type,
  # with assets, liabilities and net worth. Accounts can be created by hand (cash, wallets, loans, …),
  # edited, reordered, archived (history kept), deleted when nothing uses them, and set to the balance
  # the person sees with an adjustment entry.
  class AccountsController < BaseController
    FIELDS = %w[custom_name name account_type account_subtype opening_balance opening_balance_on credit_limit statement_day due_day include_in_net_worth note archived_at sort_order].freeze

    before_action :load_account, except: [:index, :new, :create, :reorder]

    def index
      AccountCategory.restore_defaults!(current_user) unless current_user.finance_account_categories.exists?
      if session[:last_account_capture]
        @last_capture = current_user.finance_command_executions.where(action_id: AccountCapture::ACTION, idempotency_key: session[:last_account_capture], undone_at: nil)
          .where("undo_expires_at > ?", Time.current).pick(:idempotency_key)
      end
      @table = AccountTableData.new(user: current_user, profile: @profile, today: finance_today)
      @consolidated = @table.consolidated
      @ai = {available: ai_available?, consented: AskBilliePermission.allowed?(current_user)}
    end

    # Sent with the page shell in one round trip (BaseController#warm_page_queries).
    def page_queries
      return [] unless action_name == "index"
      queries = AccountTableData.independent_queries(current_user, today: finance_today)
      queries << FixedAsset.where(user_id: current_user.id).ordered if module_enabled?("fixed_assets")
      queries << AccountTableData.loans(current_user) if FixedAssets::Entitlements.granted?(current_user, "financing.engine")
      queries
    end
    private :page_queries

    def new
      @account = current_user.finance_bank_accounts.new(manual: true, display_type: params[:type].presence_in(BankAccount::DISPLAY_TYPES) || "cash",
        currency: @profile.currency, opening_balance_on: finance_today)
      load_form_options
    end

    def create
      @account = current_user.finance_bank_accounts.new(account_params.merge(manual: true, currency: params.dig(:finance_bank_account, :currency).presence || @profile.currency,
        sort_order: (current_user.finance_bank_accounts.maximum(:sort_order) || 0) + 1))
      @account.name = @account.custom_name.presence || I18n.t("billie.ledger.account_types.#{@account.display_type}", default: "Account")
      @account.identity_key = BankAccount.statement_key(@account.bank_name, @account.last4, @account.account_type)
      resolve_custom_institution
      resolve_category
      AccountCategoryAssignment.apply!(@account) if @account.category_auto_assigned
      if @account.save
        sync_tags(@account)
        sync_crypto_holdings(@account)
        audit!("create", @account, {}, audit_values(@account, FIELDS))
        save_currency_display(@account)
        redirect_to finance_accounts_path, notice: I18n.t("billie.ledger.accounts.created", name: @account.display_name)
      else
        load_form_options
        render :new, status: :unprocessable_entity
      end
    end

    def edit
      facts = AccountFacts.new(user: current_user, today: finance_today, profile_currency: @profile.currency, accounts: @bank_accounts)
      @observation = BalanceSync.reconciliation_evidence(current_user, facts: facts)[@account.id]
      @balance = @account.balance
      load_form_options
    end

    def update
      before = audit_values(@account, FIELDS)
      attributes = account_params
      attributes[:currency] = params.dig(:finance_bank_account, :currency) if @account.currency.blank? && params.dig(:finance_bank_account, :currency).present?
      # A category the person picks by hand stops being auto-assigned; it is never silently reset by
      # an unrelated field changing (spec §9.1 "Reset to auto" is the only way back).
      attributes[:category_auto_assigned] = false if attributes.key?(:account_category_id) && attributes[:account_category_id].present?
      if params[:reset_category_to_auto] == "1"
        attributes[:category_auto_assigned] = true
        attributes[:account_category_id] = nil
      end
      resolve_custom_institution
      resolve_category
      # Imported accounts keep the type their statements were read with unless the person changes it.
      if @account.update(attributes)
        AccountCategoryAssignment.apply!(@account) && @account.save if @account.category_auto_assigned
        sync_tags(@account) if params.key?(:tag_ids)
        sync_crypto_holdings(@account) if params.key?(:crypto_holdings)
        audit!("update", @account, before, audit_values(@account, FIELDS))
        save_currency_display(@account)
        redirect_to finance_accounts_path, notice: I18n.t("billie.ledger.accounts.updated", name: @account.display_name)
      else
        @balance = @account.balance
        load_form_options
        render :edit, status: :unprocessable_entity
      end
    end

    # Currency Display (single | multi) for this viewer and account (multi-currency-ledger.md §7). Writes only
    # the preference row: the account, its subledgers and every financial record stay as they are. Another
    # owner's account is not found (404) through load_account.
    def currency_display
      mode = params[:mode].to_s
      return head :unprocessable_entity unless AccountDisplayPreference::MODES.include?(mode)
      AccountDisplayPreference.set!(user: current_user, account: @account, mode: mode)
      respond_to do |format|
        format.json { render json: {account_id: @account.id.to_s, currency_display: mode} }
        format.html { redirect_to finance_accounts_path, notice: I18n.t("billie.multi_currency.display.saved") }
      end
    end

    def archive
      before = audit_values(@account, FIELDS)
      @account.update!(archived_at: Time.current)
      audit!("archive", @account, before, audit_values(@account, FIELDS))
      redirect_to finance_accounts_path, notice: I18n.t("billie.ledger.accounts.archived", name: @account.display_name)
    end

    def unarchive
      before = audit_values(@account, FIELDS)
      @account.update!(archived_at: nil)
      audit!("unarchive", @account, before, audit_values(@account, FIELDS))
      redirect_to finance_accounts_path, notice: I18n.t("billie.ledger.accounts.unarchived", name: @account.display_name)
    end

    # Moves an account one place up or down among the accounts of its type.
    def move
      siblings = current_user.finance_bank_accounts.ordered.where(account_type: @account.account_type).select { |a| a.display_type == @account.display_type }
      index = siblings.index(@account)
      other = siblings[(params[:direction] == "up") ? index - 1 : index + 1] if index
      if other && (params[:direction] != "up" || index.positive?)
        BankAccount.transaction do
          siblings.each_with_index { |account, position| account.update_columns(sort_order: position) }
          a, b = @account.reload.sort_order, other.reload.sort_order
          @account.update_columns(sort_order: b)
          other.update_columns(sort_order: a)
        end
      end
      redirect_to finance_accounts_path
    end

    # Saves the order chosen by dragging in the accounts table. `ids` lists the person's accounts in
    # their new order; accounts left out keep their place after the listed ones. Ids that are not the
    # person's are refused, so nothing is changed.
    def reorder
      ids = Array(params[:ids]).map(&:to_s)
      accounts = current_user.finance_bank_accounts.ordered.to_a
      known = accounts.index_by { |a| a.id.to_s }
      return head :unprocessable_entity if ids.empty? || ids.uniq.size != ids.size || ids.any? { |id| !known.key?(id) }
      order = ids.map { |id| known[id] } + accounts.reject { |a| ids.include?(a.id.to_s) }
      BankAccount.transaction do
        order.each_with_index { |account, position| account.update_columns(sort_order: position) unless account.sort_order == position }
      end
      respond_to do |format|
        format.json { head :no_content }
        format.html { redirect_to finance_accounts_path }
      end
    end

    # Records a balance adjustment (余额): the difference between the computed and the real balance.
    def adjust
      on = params[:on].present? ? Date.iso8601(params[:on]) : finance_today
      value = params[:balance].to_s.strip.delete(",")
      if params[:amount_as_owed] == "1" && @account.liability?
        raise Ledger::Invalid, "amount_required" unless value.match?(/\A-?\d+(?:\.\d{1,2})?\z/)
        value = (-BigDecimal(value)).to_s("F")
      end
      entry = ledger.adjust_balance(@account, value, on: on, note: params[:note])
      redirect_to finance_accounts_path, notice: I18n.t("billie.ledger.accounts.adjusted", name: @account.display_name, amount: helpers.finance_money(entry.amount, @profile.currency))
    rescue Ledger::Invalid, Date::Error => error
      redirect_to edit_finance_account_path(@account), alert: ledger_errors(error.respond_to?(:codes) ? error.codes : "date_invalid")
    end

    def destroy
      if current_user.finance_transactions.where(bank_account_id: @account.id).exists? || @account.statements.exists?
        return redirect_to finance_accounts_path, alert: I18n.t("billie.ledger.accounts.in_use", name: @account.display_name)
      end
      # Receipts are evidence a person keeps; deleting the account must never delete or orphan them.
      if current_user.finance_receipts.where(bank_account_id: @account.id).exists?
        return redirect_to finance_accounts_path, alert: I18n.t("billie.ledger.accounts.in_use_receipts", name: @account.display_name)
      end
      before = audit_values(@account, FIELDS)
      ActiveRecord::Base.transaction do
        @account.destroy!
        audit!("delete", @account, before, {})
      end
      redirect_to finance_accounts_path, notice: I18n.t("billie.ledger.accounts.deleted", name: @account.display_name)
    rescue ActiveRecord::InvalidForeignKey
      # Something else started referencing the account between the checks and the delete
      # (or a table added later): refuse instead of failing with a 500. Nothing was deleted.
      redirect_to finance_accounts_path, alert: I18n.t("billie.ledger.accounts.in_use", name: @account.display_name)
    end

    private

    # Billie AI on Accounts & Assets runs through Ask Billie's tool agent (Ai::Agent). Whether a model with
    # tools is allowed for this person is decided by the same policy; nothing is called here.
    def ai_available?
      Ai::Router.available?(current_user, Ai::Tasks::AGENT, tools: true)
    rescue => error
      Rails.logger.warn("[accounts] ai_available? failed: #{error.class}: #{error.message.to_s.truncate(200)}")
      false
    end

    # The Currency Display choice from the account form, when one was submitted. Preference only.
    def save_currency_display(account)
      mode = params[:currency_display].to_s
      AccountDisplayPreference.set!(user: current_user, account: account, mode: mode) if AccountDisplayPreference::MODES.include?(mode)
    end

    def load_account
      @account = current_user.finance_bank_accounts.find(params[:id])
    end

    # Datalist options for the institution combobox (global registry + this person's own, spec §4),
    # and this person's category/tag lists for the category and tags fields.
    def load_form_options
      AccountCategory.restore_defaults!(current_user) unless current_user.finance_account_categories.exists?
      @institution_names = (InstitutionDomain.all.map { |i| InstitutionDomain.display_name(i, locale: I18n.locale.to_s) } +
        current_user.finance_user_institutions.pluck(:name)).uniq.sort
      @account_categories = current_user.finance_account_categories.ordered
      @account_tags = current_user.finance_tags.order(:name)
    end

    # Free text from the institution combobox (spec §4): reuse an exact global match, reuse or
    # create a personal institution otherwise, or do nothing when it already names what this account
    # already has (an unmodified edit never creates a duplicate personal institution).
    def resolve_custom_institution
      typed = params[:institution_name].to_s.squish
      return if typed.blank? || account_params[:global_institution_id].present? || account_params[:user_institution_id].present?
      return if @account.persisted? && typed.casecmp(@account.institution_display_name.to_s.squish).zero?
      matches = InstitutionDomain.all.select { |institution| InstitutionDomain.display_name(institution, locale: I18n.locale).casecmp?(typed) }
      if matches.one?
        @account.global_institution_id = matches.first.fetch("id")
        @account.user_institution = nil
      else
        @account.user_institution = InstitutionSearch.resolve_custom!(user: current_user, name: typed)
        @account.global_institution_id = nil
      end
    end

    # An explicit category pick (existing or a freshly typed name) always wins and stops
    # auto-assignment (spec §9.1); leaving both blank keeps whatever auto-assignment already decided.
    def resolve_category
      new_name = params[:new_category_name].to_s.squish
      existing_id = params.dig(:finance_bank_account, :account_category_id).presence
      if new_name.present?
        @account.account_category = AccountCategory.find_or_create_for(user: current_user, name: new_name)
        @account.category_auto_assigned = false
      elsif existing_id
        @account.account_category = current_user.finance_account_categories.find_by(id: existing_id)
        @account.category_auto_assigned = false
      end
    end

    def sync_tags(account)
      new_name = params[:new_tag_name].to_s.squish
      tag_ids = Array(params[:tag_ids]).map(&:to_i).select(&:positive?)
      if new_name.present?
        tag = Tag.find_or_create_for(user: current_user, name: new_name)
        tag_ids << tag.id if tag
      end
      allowed = current_user.finance_tags.where(id: tag_ids).pluck(:id)
      account.tag_ids = allowed
    end

    # [{crypto_asset_id:, quantity:}, ...] — upserts by asset, drops rows the person removed, skips
    # any unknown asset id instead of failing the whole account save (spec §13.1: an account is
    # creatable before its holdings are fully entered).
    def sync_crypto_holdings(account)
      return unless account.crypto?
      rows = Array(params[:crypto_holdings]).filter_map do |row|
        asset_id = row[:crypto_asset_id].to_s
        next unless CryptoAsset.exists?(asset_id)
        quantity = row[:quantity].to_s.delete(",").strip
        next unless quantity.match?(/\A\d*(\.\d+)?\z/) && !quantity.empty?
        [asset_id, quantity]
      end.to_h
      account.crypto_holdings.where.not(crypto_asset_id: rows.keys).destroy_all
      rows.each do |asset_id, quantity|
        holding = account.crypto_holdings.find_or_initialize_by(crypto_asset_id: asset_id)
        holding.update!(quantity: quantity)
      end
    end

    def account_params
      permitted = params.require(:finance_bank_account).permit(:custom_name, :bank_name, :last4, :account_type, :display_type, :opening_balance, :opening_balance_on, :credit_limit,
        :statement_day, :due_day, :include_in_net_worth, :note, :global_institution_id, :user_institution_id, :account_category_id, :crypto_kind)
      if permitted.key?(:opening_balance) || action_name == "create"
        value = permitted[:opening_balance].to_s.delete(",").strip
        permitted[:balance_pending] = value.empty?
        permitted[:balance_source] = value.empty? ? "default" : "manual"
        # The assisted form asks for debt owed. Older callers still submit a signed ledger value.
        type = permitted[:display_type].presence || permitted[:account_type] || @account&.account_type
        type = BankAccount::SUBTYPES[type] || type
        if params[:amount_as_owed] == "1" && Domain.liability?(type) && value.match?(/\A-?\d+(?:\.\d{1,2})?\z/)
          value = (-BigDecimal(value)).to_s("F")
        end
        permitted[:opening_balance] = value.presence || "0"
      end
      permitted[:credit_limit] = permitted[:credit_limit].to_s.delete(",").presence if permitted.key?(:credit_limit)
      permitted[:statement_day] = permitted[:statement_day].presence if permitted.key?(:statement_day)
      permitted[:due_day] = permitted[:due_day].presence if permitted.key?(:due_day)
      permitted[:balance_snapshot] = false if permitted[:balance_pending] || (permitted.key?(:opening_balance_on) && permitted[:opening_balance_on].blank?)
      permitted[:opening_balance_on] = permitted[:opening_balance_on].presence if permitted.key?(:opening_balance_on)
      permitted
    end
  end
end
