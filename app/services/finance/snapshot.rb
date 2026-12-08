require "bigdecimal"

module Finance
  class Snapshot
    BOOKING_MONTH = Arel.sql("DATE_TRUNC('month', booked_on::timestamp)::date").freeze

    def initialize(user:, start_date: nil, end_date: nil, account_id: nil)
      @user = user
      @start_date = start_date
      @end_date = end_date
      @account_id = account_id
      unless [start_date, end_date].compact.all? { |date| date.is_a?(Date) }
        raise ArgumentError, "Snapshot date bounds must be Date values."
      end
      if start_date && end_date && start_date > end_date
        raise ArgumentError, "Snapshot start date must not be after its end date."
      end
    end

    def to_h
      # Trashed entries never count anywhere; income and expense follow `kind` (finance-domain-spec §2).
      all_transactions = Transaction.live.where(user_id: @user.id)
      all_transactions = all_transactions.where("booked_on >= ?", @start_date) if @start_date
      all_transactions = all_transactions.where("booked_on <= ?", @end_date) if @end_date
      all_transactions = all_transactions.where(bank_account_id: @account_id) if @account_id
      included = all_transactions.included
      profile = Profile.find_by(user_id: @user.id)
      currency = Fx::Preferences.new(@user).read[:base_currency]
      values = Fx::LedgerValues.new(currency: currency)
      # The same entries as `included`, in the form Finance::Flows can also answer from the materialized facts.
      flows = Flows.new(values: values, evidence: false)
      counted = Flows::Scope.new(user_id: @user.id, from: @start_date, to: @end_date, account_id: @account_id)
      income_by_category = flows.grouped(counted.with(kinds: Domain::INCOME_KINDS), :category)
      income = income_by_category.values.sum(BigDecimal(0))
      # A refund (positive, kind refund) reduces spending; a card repayment or transfer never counts.
      expenses = -flows.sum(counted.with(kinds: Domain::EXPENSE_KINDS))
      monthly = flows.grouped(counted, :month, :kind)
        .group_by { |(month, _kind), _amount| month }
        .sort_by(&:first)
        .map do |month, totals|
          amounts_by_kind = totals.to_h { |(_month, kind), amount| [kind, amount] }
          incoming = Domain::INCOME_KINDS.sum(BigDecimal(0)) { |kind| amounts_by_kind.fetch(kind, 0) }
          outgoing = -Domain::EXPENSE_KINDS.sum(BigDecimal(0)) { |kind| amounts_by_kind.fetch(kind, 0) }
          {month: month, income: incoming, expenses: outgoing, net: incoming - outgoing}
        end
      categories = flows.grouped(counted.with(kinds: Domain::EXPENSE_KINDS), :category)
        .map { |name, amount| {name: name, amount: -amount} }
        .select { |category| category[:amount].positive? }
        .sort_by { |category| -category[:amount] }

      {
        currency: currency, missing_valuations: values.missing_ids.size,
        current_balance: (if profile && profile.currency != currency
                            Fx::History.new.convert(on: @user.finance_today, amount: profile.current_balance, from: profile.currency, to: currency)[:converted_amount]&.to_d
                          else
                            profile&.current_balance || BigDecimal(0)
                          end),
        income: income,
        expenses: expenses,
        net: income - expenses,
        transaction_count: all_transactions.count,
        statement_count: (@start_date || @end_date || @account_id) ? all_transactions.distinct.count(:statement_id) : Statement.where(user_id: @user.id).count,
        uncategorized_count: included.where(category: "Uncategorized").count,
        tax_review_count: all_transactions.where(tax_review: true, excluded: false).count,
        excluded_count: all_transactions.where(excluded: true).count,
        transfer_count: all_transactions.where(kind: %w[transfer card_payment], excluded: false).count,
        period_start: included.minimum(:booked_on),
        period_end: included.maximum(:booked_on),
        categories: categories,
        income_categories: income_by_category.filter_map { |name, amount| {name: name, amount: amount} if amount.positive? }
          .sort_by { |category| [-category[:amount], category[:name]] },
        monthly: monthly,
        recent_transactions: all_transactions.recent_first.limit(8).to_a
      }
    end
  end
end
