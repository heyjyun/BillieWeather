require "bigdecimal"

module Finance
  # Everything an exported report contains, for one person and one dashboard period.
  # Totals come from the same services the dashboard uses (Snapshot, BalanceSync,
  # AccountOverview), so a downloaded report always matches what was on screen.
  # Every query is scoped to `user`; nothing here accepts a record id from outside.
  class Report
    SHEETS = %w[overview accounts categories transactions].freeze

    Row = Struct.new(:booked_on, :account, :merchant, :description, :category, :amount, :currency,
      :tax_review, :excluded, :counted, keyword_init: true)

    attr_reader :user, :profile, :period, :balance_summary

    # `balance_summary` is the BalanceSync summary the controller already computed for this request.
    def initialize(user:, profile:, period:, balance_summary: nil)
      raise ArgumentError, "profile must belong to user" unless profile.user_id == user.id
      @user = user
      @profile = profile
      @period = period
      @balance_summary = balance_summary || BalanceSync.summary(user: user)
    end

    def currency
      @currency ||= Fx::Preferences.new(user).read[:base_currency]
    end

    def snapshot
      @snapshot ||= Snapshot.new(user: user, start_date: period.start_date, end_date: period.end_date).to_h
    end

    def account_overview
      @account_overview ||= AccountOverview.new(summary: balance_summary, profile: profile)
    end

    # The balance shown on the dashboard's balance card; nil when none is known.
    def available_balance
      if user.finance_bank_accounts.where.not(currency: profile.currency).exists?
        return Fx::Portfolio.new(user: user, on: user.finance_today).value(to: currency)[:available_funds]&.to_d
      end
      in_reporting_currency(profile.displayed_balance(balance_summary))
    end

    def in_reporting_currency(amount)
      return amount if amount.nil? || profile.currency == currency
      @current_valuation ||= Fx::Valuation.new(snapshot: Fx::Store.new.latest(on: user.finance_today), on: user.finance_today)
      @current_valuation.convert(amount: amount, from: profile.currency, to: currency)[:converted_amount]&.to_d
    end

    def balance_as_of
      profile.manual_balance? ? profile.balance_as_of : balance_summary[:as_of_start]
    end

    # Spending by category with each category's share of total expenses (0..1, nil when there are no expenses).
    def categories
      expenses = snapshot[:expenses].to_d
      snapshot[:categories].map do |category|
        category.merge(share: expenses.positive? ? (category[:amount].to_d / expenses) : nil)
      end
    end

    # Every transaction in the period, newest first. Categories are read as stored, so a
    # category the person corrected is exactly what is exported.
    def each_transaction_row
      return enum_for(:each_transaction_row) unless block_given?
      scope = Transaction.live.where(user_id: user.id).includes(:merchant, :bank_account, statement: :bank_account).order(booked_on: :desc, id: :desc)
      scope = scope.where("booked_on >= ?", period.start_date) if period.start_date
      scope = scope.where("booked_on <= ?", period.end_date) if period.end_date
      currency = profile.currency || "USD"
      scope.each { |transaction| yield self.class.row_for(transaction, user: user, currency: currency) }
    end

    # One export row for a transaction the caller has already scoped to `user`.
    def self.row_for(transaction, user:, currency: nil)
      raise ArgumentError, "transaction must belong to user" unless transaction.user_id == user.id
      statement = transaction.statement
      account = [transaction.bank_account, statement&.bank_account].compact.find { |candidate| candidate.user_id == user.id }
      Row.new(
        booked_on: transaction.booked_on,
        account: account&.display_name || statement&.filename || "",
        merchant: transaction.merchant&.name || Categorizer.merchant_key(transaction.original_description.presence || transaction.description)&.titleize,
        description: transaction.description,
        category: transaction.category,
        amount: transaction.amount,
        currency: transaction.source_currency.presence || statement&.currency.presence || account&.currency,
        tax_review: transaction.tax_review,
        excluded: transaction.excluded,
        counted: transaction.counted?
      )
    end

    def filename(extension)
      range = if period.start_date && period.end_date
        "#{period.start_date.iso8601}-to-#{period.end_date.iso8601}"
      else
        "all-time"
      end
      "billieweather-report-#{range}-#{user.finance_today.iso8601}.#{extension}"
    end
  end
end
