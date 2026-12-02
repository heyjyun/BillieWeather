module Finance
  # A financial account (账户): a bank account or card found in an imported statement, or one created by
  # hand (cash, wallet, loan, receivable, …). Balance = opening balance + every live entry (derived).
  class BankAccount < ActiveRecord::Base
    self.table_name = "finance_bank_accounts"

    KINDS = %w[cash credit unknown].freeze
    TYPES = Domain::ACCOUNT_TYPES
    SUBTYPES = Domain::ACCOUNT_SUBTYPES
    DISPLAY_TYPES = Domain::DISPLAY_TYPES

    belongs_to :user
    has_many :statements, class_name: "Finance::Statement", dependent: :nullify
    has_many :statement_drafts, class_name: "Finance::StatementDraft", dependent: :nullify
    has_many :transactions, class_name: "Finance::Transaction", dependent: :restrict_with_error
    # Every account is natively multi-currency: one subledger per currency it actually holds (no capability flag).
    has_many :currency_ledgers, class_name: "Finance::AccountCurrencyLedger", inverse_of: :bank_account, dependent: :destroy
    has_many :payment_instruments, class_name: "Finance::PaymentInstrument", inverse_of: :bank_account, dependent: :destroy
    has_many :display_preferences, class_name: "Finance::AccountDisplayPreference", dependent: :delete_all

    validates :identity_key, format: {with: /\A[0-9a-f]{64}\z/}, uniqueness: {scope: :user_id}, if: -> { !manual? || identity_key.present? }
    validates :bank_name, presence: true, length: {maximum: 100}, unless: :manual?
    validates :bank_name, length: {maximum: 100}, allow_nil: true
    validates :currency, inclusion: {in: Fx::Registry::UNITS.keys}, allow_nil: true, if: :will_save_change_to_currency?
    validates :name, presence: true, length: {maximum: 100}
    validates :last4, format: {with: /\A\d{4}\z/}, unless: :manual?
    validates :last4, format: {with: /\A\d{4}\z/}, allow_blank: true, if: :manual?
    validates :kind, inclusion: {in: KINDS}
    validates :account_type, inclusion: {in: TYPES}
    validates :account_subtype, inclusion: {in: SUBTYPES.keys}, allow_nil: true
    validate { errors.add(:account_subtype, :inclusion) if account_subtype && SUBTYPES[account_subtype] != account_type }
    validates :custom_name, length: {maximum: 60}, format: {with: /\A[^\p{Cc}]*\z/, message: :control_characters}, allow_nil: true
    validates :opening_balance, numericality: {greater_than: -10**13, less_than: 10**13}
    validate do
      if (will_save_change_to_opening_balance? || will_save_change_to_currency?) && (places = Fx::Registry::UNITS[currency])
        amount = BigDecimal(opening_balance_before_type_cast.to_s, exception: false)
        errors.add(:opening_balance, :invalid) if amount && (!amount.finite? || amount != amount.round([2, places].min))
      end
      errors.add(:currency, :invalid) if persisted? && currency_in_database.present? && will_save_change_to_currency?
    end
    validates :credit_limit, numericality: {greater_than_or_equal_to: 0, less_than: 10**13}, allow_nil: true
    validates :statement_day, :due_day, numericality: {only_integer: true, in: 1..31}, allow_nil: true
    validates :note, length: {maximum: 500}

    before_validation { self.custom_name = custom_name.to_s.squish.presence }
    before_validation(on: :create) { self.currency ||= user&.finance_profile&.currency if manual? }
    before_validation :keep_legacy_kind

    scope :active, -> { where(archived_at: nil) }
    scope :ordered, -> { order(:sort_order, :id) }

    def self.statement_key(bank, suffix, type)
      kind = case type
      when "checking", "savings" then "cash"
      when "credit_card", "loan" then "credit"
      end
      return unless bank.present? && suffix.present? && kind
      StatementAccountIdentity.from_details(bank_name: bank, account_last4: suffix, account_kind: kind)[:account_key]
    end

    def self.resolve(user:, identity:)
      return unless identity && identity[:account_key].present?
      # A card registered as an instrument of an existing account (several cards, one credit line) resolves to
      # that account, so its statements never open a second account or a second liability.
      instrument = PaymentInstrument.find_by(user_id: user.id, identity_key: identity[:account_key], archived_at: nil)
      return instrument.bank_account if instrument
      find_or_create_by!(user_id: user.id, identity_key: identity[:account_key]) do |account|
        account.balance_pending = true
        account.bank_name = identity[:bank_name]
        account.name = identity[:account_name].to_s.sub(/\s*•+\d{4}\z/, "").presence || "Account"
        account.last4 = identity[:account_last4]
        account.kind = identity[:account_kind]
        account.account_type = Domain.account_type_from_legacy(identity[:account_kind], "web")
      end
    end

    # What the person sees everywhere. A name they typed always wins over the one read from the statement.
    def display_name
      custom_name.presence || auto_name
    end

    # The name read from the statement: bank, account type and last four digits.
    def auto_name
      return name if manual?
      "#{bank_name} · #{localized_account_type} · ••#{last4}"
    end

    def localized_account_type
      key = {"Checking" => "checking", "Savings" => "savings", "Credit account" => "credit_account",
             "Cash account" => "cash_account", "Account" => "account"}[name]
      key ? I18n.t("billie.helpers.labels.#{key}") : name
    end

    def liability?
      Domain.liability?(account_type)
    end

    # The type people see and choose: the subtype (mortgage, term deposit, ...) or the base type.
    def display_type
      (account_subtype if account_subtype && SUBTYPES[account_subtype] == account_type) || account_type
    end

    # An explicit choice of a display type: a subtype stores its base type; a base type clears the subtype.
    def display_type=(value)
      value = value.to_s
      if (base = SUBTYPES[value])
        self[:account_type] = base
        self.account_subtype = value
      else
        self[:account_type] = value
        self.account_subtype = nil
      end
    end

    # Writers that pass a display type (account capture, older forms) store it as base + subtype; a base
    # type keeps a subtype that still fits it, so a refined classification is never silently dropped.
    def account_type=(value)
      value = value.to_s
      if SUBTYPES.key?(value)
        self.display_type = value
        return
      end
      super
      self.account_subtype = nil if account_subtype && SUBTYPES[account_subtype] != value
    end

    def self.display_types_for(base_type)
      DISPLAY_TYPES.select { |type| (SUBTYPES[type] || type) == base_type }
    end

    def archived?
      archived_at.present?
    end

    # Native balance of the primary currency: opening balance plus every confirmed posting in that currency up to
    # `as_of` (inclusive). Excluded rows still move money; pending entries do not (multi-currency-ledger.md §4).
    # Postings in other currencies belong to their own subledgers: see #native_balances.
    def balance(as_of: nil)
      return if balance_pending? || (balance_snapshot? && as_of && opening_balance_on > as_of)
      scope = transactions.live.left_outer_joins(:statement, :bank_account)
      scope = scope.where("booked_on > ?", opening_balance_on) if balance_snapshot?
      scope = scope.where("booked_on <= ?", as_of) if as_of
      scope = scope.where("#{Amounts::Sql.currency} = ?", currency) if currency
      opening_balance + scope.sum(Amounts::Sql.posted_amount)
    end

    # [{currency:, amount:, primary:, observed_on:}] for every currency subledger with a known position.
    def native_balances(as_of: nil)
      Amounts::NativeBalances.new(user: user, as_of: as_of, account_ids: [id]).for_account(self).map(&:to_h)
    end

    def self.balances_for(user, as_of: nil)
      sums = Transaction.live.left_outer_joins(:statement, :bank_account).where(user_id: user.id).where.not(bank_account_id: nil)
        .where("NOT finance_bank_accounts.balance_snapshot OR booked_on > finance_bank_accounts.opening_balance_on")
        .where("finance_bank_accounts.currency IS NULL OR #{Amounts::Sql.currency} = finance_bank_accounts.currency")
      sums = sums.where("booked_on <= ?", as_of) if as_of
      totals = sums.group(:bank_account_id).sum(Amounts::Sql.posted_amount)
      where(user_id: user.id).to_h { |account| [account.id, ((account.balance_pending? || (account.balance_snapshot? && as_of && account.opening_balance_on > as_of)) ? nil : account.opening_balance + (totals[account.id] || 0))] }
    end

    # Assets, liabilities (positive amount owed) and net worth over accounts included in net worth.
    def self.net_worth_for(user, as_of: nil)
      currency = Fx::Preferences.new(user).read[:base_currency]
      day = as_of || user.finance_today
      result = Fx::Portfolio.new(user: user, on: day).value(to: currency)
      %i[assets liabilities net_worth].index_with { |key| result.dig(:totals, key)&.to_d }
        .merge(currency: currency, missing: result[:missing])
    end

    private

    # The older `kind` column (cash|credit|unknown) is still read by balance summaries.
    def keep_legacy_kind
      return unless will_save_change_to_account_type? || new_record?
      self.kind = if Domain.liability?(account_type) then "credit"
      elsif %w[checking savings].include?(account_type) then "cash"
      else
        manual? ? "unknown" : kind.presence || "unknown"
      end
    end
  end
end
