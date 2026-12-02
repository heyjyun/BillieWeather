module Finance
  module FixedAssets
    # The one-row Financing selector of Quick Add Asset and the asset page: Add later, Fully owned, Link existing
    # loan, Add new loan. Loans stay canonical liability accounts (finance_bank_accounts); this only links them.
    #
    # - add_later: financing_status "unspecified". Debt is unknown, never zero.
    # - fully_owned: the person confirms there is no associated loan (0 debt). Refused while a loan is linked.
    # - link_existing: links one of the person's liability accounts (a loan may secure several assets; then an
    #   allocation is needed for per-asset equity, see FixedAssetLiability).
    # - add_new: creates a manual loan account (balance owed as its opening balance, unknown when left blank)
    #   and optional terms (Finance::LoanTerms), then links it. Advanced terms belong to the Financing Engine.
    #
    # Runs inside the caller's transaction; raises ActiveRecord::RecordInvalid / Invalid on bad input.
    class FinancingChoice
      CHOICES = %w[add_later fully_owned link_existing add_new].freeze
      Invalid = Class.new(StandardError) {
        attr_reader :code
        def initialize(code) = (@code = code
                                super(code.to_s))
      }

      attr_reader :created_account

      def initialize(user:, asset:, today:)
        @user, @asset, @today = user, asset, today
      end

      # params: {choice:, loan_account_id:, allocation_percent:, new_loan: {name, lender, balance, original_principal, rate, payment, loan_type}}
      def apply!(params)
        params = (params.respond_to?(:to_unsafe_h) ? params.to_unsafe_h : params.to_h).with_indifferent_access
        case params[:choice].presence_in(CHOICES) || "add_later"
        when "add_later"
          @asset.update!(financing_status: "unspecified") if @asset.liability_links.empty?
        when "fully_owned"
          raise Invalid.new(:loan_linked) if @asset.liability_links.exists?
          @asset.update!(financing_status: "fully_owned")
        when "link_existing"
          account = BankAccount.where(user_id: @user.id, archived_at: nil).find_by(id: params[:loan_account_id])
          raise Invalid.new(:loan_missing) unless account&.liability?
          link!(account, params)
        when "add_new"
          link!(create_loan!(params[:new_loan] || {}), params)
        end
        @asset
      end

      private

      def link!(account, params)
        allocation = Input.money(params[:allocation_percent])
        raise Invalid.new(:allocation_invalid) if allocation == :invalid
        FixedAssetLiability.create!(user_id: @user.id, fixed_asset: @asset, bank_account: account, allocation_percent: allocation,
          original_principal: LoanTerms.find_by(user_id: @user.id, bank_account_id: account.id)&.original_principal&.then { |p| p.positive? ? p : nil })
        @asset.update!(financing_status: "financed")
      end

      def create_loan!(raw)
        raw = raw.to_h.with_indifferent_access
        balance = Input.money(raw[:balance])
        principal = Input.money(raw[:original_principal])
        rate = Input.money(raw[:rate])
        payment = Input.money(raw[:payment])
        raise Invalid.new(:loan_amount_invalid) if [balance, principal, rate, payment].include?(:invalid)
        type = raw[:loan_type].presence_in(%w[mortgage auto_loan personal_loan]) || default_loan_type
        name = raw[:name].to_s.squish.first(60).presence || I18n.t("billie.fixed_assets.financing.new_loan_default_name", name: @asset.name.first(40))
        account = BankAccount.create!(user_id: @user.id, manual: true, account_type: "loan", account_subtype: type, custom_name: name, name: name,
          bank_name: raw[:lender].to_s.squish.first(100).presence, currency: @asset.currency,
          opening_balance: balance ? -balance : 0, balance_pending: balance.nil?, opening_balance_on: @today, include_in_net_worth: true,
          sort_order: (BankAccount.where(user_id: @user.id).maximum(:sort_order) || 0) + 1)
        if [principal, rate, payment, raw[:lender].presence].any?
          LoanTerms.create!(user_id: @user.id, bank_account: account, lender: raw[:lender], original_principal: principal, contractual_rate: rate,
            scheduled_payment: payment, payment_frequency: (payment ? "monthly" : nil), loan_type: {"mortgage" => "mortgage", "auto_loan" => "vehicle"}.fetch(type, "personal"))
        end
        @created_account = account
      end

      def default_loan_type
        {"real_estate" => "mortgage", "vehicle" => "auto_loan"}.fetch(@asset.category, "personal_loan")
      end
    end
  end
end
