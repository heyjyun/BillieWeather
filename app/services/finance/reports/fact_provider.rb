require "bigdecimal"

module Finance
  module Reports
    # Reports 2.0 web fact provider (docs/architecture/reports-2.md §Calculation): the Facts document
    # (`billie-report-facts/1`, camelCase keys exactly as packages/reporting/src/studio/facts.ts) for ONE
    # person and one window. The shared engine (packages/reporting/src/studio/engine.ts) only groups these
    # facts; every classification and valuation here comes from the authoritative services:
    #
    # - entries: Transaction.live for user_id (cancelled postings are "excluded"); amount basis and currency
    #   from Fx::LedgerValues (Amounts::Sql basis, conversion at the entry's own date, transaction FX evidence);
    #   no usable rate → amount nil (never zero) and counted in quality.missingRates;
    # - flow: Domain.counts_as(kind) → income / expense (refunds are expense with a negative amount, so they
    #   net); transfer and card_payment → "transfer"; opening_balance, adjustment, ignored and excluded rows →
    #   "excluded". Fact amount: income = value, expense = −value (account-signed), transfer = |value|,
    #   excluded = value;
    # - category path: CategoryTree#path_names (Uncategorized → []);
    # - balances: LedgerReport#net_worth (Fx::Portfolio + FixedAssets::Portfolio; crypto only for today) at each
    #   month end in the window, and per account at the window end. Liabilities are the positive amount owed;
    #   credit limits are never read. Unknown balances are nil and counted as missing;
    # - budgets: Budget#status_on per budget period overlapping the window (read-only); project budgets and
    #   budgets planned in another currency are left out with a note;
    # - recurring: active income/expense RecurringRule rows as monthly equivalents (RecurringSummary's amount
    #   rules: unknown amounts stay nil, estimated = midpoint);
    # - exchangeRates: reference rates on the as-of day for the window's foreign currencies (audit list only).
    #
    # Owner-scoped (user_id) queries only, bounded by ROW_LIMIT (newest rows kept; quality.truncated) and
    # MAX_MONTHS balance/budget points; associations are plucked once (no N+1).
    class FactProvider
      POLICY_VERSION = "rails-facts/1".freeze
      ROW_LIMIT = 50_000
      MAX_MONTHS = 120
      PER_MONTH = {"daily" => BigDecimal(365) / 12, "weekly" => BigDecimal(52) / 12, "monthly" => BigDecimal(1), "yearly" => BigDecimal(1) / 12}.freeze

      def initialize(user:, start_date:, end_date:, today: nil, row_limit: ROW_LIMIT, generated_at: nil)
        @user = user
        @start = start_date && Date.iso8601(start_date.to_s)
        @end = Date.iso8601(end_date.to_s)
        @today = today ? Date.iso8601(today.to_s) : user.finance_today
        @row_limit = row_limit
        @generated_at = generated_at || Time.now.utc.iso8601
        @notes = []
      end

      def currency = @currency ||= Fx::Preferences.new(@user).read[:base_currency]

      def exponent = Fx::Registry::UNITS.fetch(currency, 2)

      def to_h
        transactions, truncated, missing = transactions_facts
        {
          schema: "billie-report-facts/1", provider: "rails", policyVersion: POLICY_VERSION, currency: currency, exponent: exponent,
          generatedAt: @generated_at, coverage: {start: @start&.iso8601, end: @end.iso8601},
          transactions: transactions, balances: balance_points, accounts: account_balances, budgets: budget_lines,
          recurring: recurring_items, exchangeRates: exchange_rates(transactions),
          quality: {missingRates: missing, uncategorized: transactions.count { |t| %w[income expense].include?(t[:flow]) && t[:category].empty? },
                    truncated: truncated, earliestData: earliest&.iso8601, notes: @notes.uniq},
          features: features
        }
      end

      # The engine's flow for a stored kind.
      def self.flow(kind, excluded)
        return "excluded" if excluded
        counts = Domain.counts_as(kind)
        return counts if counts
        %w[transfer card_payment].include?(kind.to_s) ? "transfer" : "excluded"
      end

      private

      def scope
        relation = Transaction.live.where(user_id: @user.id).where(booked_on: ..@end)
        @start ? relation.where(booked_on: @start..) : relation
      end

      def earliest
        @earliest ||= Transaction.live.where(user_id: @user.id).minimum(:booked_on)
      end

      def minor(decimal)
        decimal && (BigDecimal(decimal.to_s) * (10**exponent)).round.to_i
      end

      def transactions_facts
        ids = scope.order(booked_on: :desc, id: :desc).limit(@row_limit + 1).pluck(:id)
        truncated = ids.size > @row_limit
        ids = ids.first(@row_limit)
        @notes << "facts_truncated" if truncated
        rows = Transaction.where(id: ids, user_id: @user.id).left_outer_joins(:statement, :bank_account)
          .pluck(:id, :booked_on, :kind, :excluded, :bank_posting_status, :category, :bank_account_id, :merchant_id, :project_id,
            :recurring_rule_id, :description, Arel.sql(Fx::LedgerValues::AMOUNT), Arel.sql(Fx::LedgerValues::SOURCE))
        values = Fx::LedgerValues.new(currency: currency)
        converted = values.grouped(Transaction.where(id: ids, user_id: @user.id), :id)
        unknown = values.missing_ids
        accounts = @user.finance_bank_accounts.to_a.index_by(&:id)
        merchants = Merchant.where(user_id: @user.id).pluck(:id, :name).to_h
        projects = Project.where(user_id: @user.id).pluck(:id, :name).to_h
        tag_names = Tag.where(user_id: @user.id).pluck(:id, :name).to_h
        tags = TransactionTag.where(transaction_id: ids).pluck(:transaction_id, :tag_id).group_by(&:first)
        tree = CategoryTree.new(@user, seed_defaults: false)
        paths = Hash.new { |hash, name| hash[name] = (name.blank? || name == Transaction::UNCATEGORIZED) ? [] : tree.path_names(name) }
        facts = rows.map do |id, booked_on, kind, excluded, posting, category, account_id, merchant_id, project_id, rule_id, description, amount, source|
          flow = self.class.flow(kind, excluded || posting == "cancelled")
          value = unknown.include?(id) ? nil : minor(converted.fetch(id, 0))
          signed = if value
            case flow
            when "income" then value
            when "expense" then -value
            when "transfer" then value.abs
            else value
            end
          end
          account = accounts[account_id]
          original_currency = source || account&.currency || currency
          {
            id: id.to_s, date: booked_on.iso8601, flow: flow, amount: signed,
            originalAmount: (BigDecimal(amount.to_s) * (10**Fx::Registry::UNITS.fetch(original_currency, 2))).round.to_i, originalCurrency: original_currency,
            category: paths[category],
            account: account && {id: account.id.to_s, name: account.display_name, institution: account.institution_display_name.presence},
            merchant: merchant_id && merchants[merchant_id],
            project: project_id && projects[project_id] && {id: project_id.to_s, name: projects[project_id]},
            tags: Array(tags[id]).filter_map { |_, tag_id| tag_names[tag_id] && {id: tag_id.to_s, name: tag_names[tag_id]} }.sort_by { |t| t[:name] },
            recurring: !rule_id.nil?, description: description.to_s, workspace: nil
          }
        end
        facts.sort_by! { |t| [t[:date], t[:id].rjust(20, "0")] }
        [facts, truncated, facts.count { |t| t[:amount].nil? }]
      end

      def last_day = [@end, @today].min

      def month_ends
        first = @start || earliest
        return [] unless first
        days = []
        month = first.beginning_of_month
        while month <= last_day
          days << [month.end_of_month, last_day].min
          month = month.next_month
        end
        days.last(MAX_MONTHS)
      end

      def net_worth_on(day)
        LedgerReport.new(user: @user, start_date: day, end_date: day).net_worth
      end

      def balance_points
        return nil unless @user.finance_bank_accounts.exists?
        month_ends.map do |day|
          result = net_worth_on(day)
          known = result[:known_totals]
          valued = result[:rows].any? { |row| row[:converted_amount] }
          {on: day.iso8601, assets: valued ? minor(known[:assets]) : nil, liabilities: valued ? minor(known[:liabilities]) : nil,
           netWorth: valued ? minor(known[:net_worth]) : nil, missing: result[:missing]}
        end
      end

      def account_balances
        accounts = @user.finance_bank_accounts.to_a.index_by { |a| a.id.to_s }
        return nil if accounts.empty?
        day = last_day
        result = Fx::Portfolio.new(user: @user, on: day).value(to: currency)
        merged = {}
        result[:rows].each do |row|
          account = accounts[row[:account]]
          id = row[:account]
          entry = merged[id] ||= {id: id, name: account&.display_name || id, institution: account&.institution_display_name.presence,
                                  side: row[:liability] ? "liability" : "asset", type: account&.account_type || id, balance: 0,
                                  originalCurrency: account&.currency || row[:original_currency], unknown: false}
          value = minor(row[:converted_amount])
          if value.nil?
            entry[:unknown] = true
          else
            entry[:balance] += row[:liability] ? -value : value
          end
        end
        list = merged.values.map { |entry| entry.except(:unknown).merge(balance: entry[:unknown] ? nil : entry[:balance]) }
        fixed = FixedAssets::Portfolio.new(user: @user, today: day, currency: currency).net_worth_addition
        if fixed[:amount].nonzero?
          list << {id: "fixed_assets", name: "Fixed assets", institution: nil, side: "asset", type: "fixed_asset", balance: minor(fixed[:amount]), originalCurrency: currency}
        end
        if fixed[:unknown].positive?
          list << {id: "fixed_assets_unvalued", name: "Fixed assets (unvalued)", institution: nil, side: "asset", type: "fixed_asset", balance: nil, originalCurrency: currency}
        end
        # Crypto only for today, as LedgerReport#net_worth: there is no historical price series.
        if day == @user.finance_today
          crypto = MarketData::Portfolio.for(@user, currency: currency)
          if crypto.held?
            addition = crypto.net_worth_addition
            list << {id: "crypto", name: "Crypto", institution: nil, side: "asset", type: "crypto",
                     balance: addition.fetch(:unknown).positive? ? nil : minor(addition.fetch(:amount)), originalCurrency: currency}
          end
        end
        list
      end

      def budget_lines
        budgets = @user.finance_budgets.where.not(status: "archived").to_a
        return nil if budgets.empty?
        tree = CategoryTree.new(@user, seed_defaults: false)
        month_start = Book.default_for(@user).month_start_day
        lines = {}
        budgets.each do |budget|
          if budget.project_id
            @notes << "project_budgets_not_reported"
            next
          end
          if budget.planning_currency != currency
            @notes << "budget_currency_differs"
            next
          end
          month_ends.each do |day|
            status = budget.status_on(day, month_start: month_start, tree: tree)
            key = [budget.id, status[:from]]
            next if lines.key?(key) || (@start && status[:to] < @start) || status[:from] > @end
            lines[key] = {periodStart: status[:from].iso8601, periodEnd: status[:to].iso8601,
              category: budget.category.present? ? tree.path_names(budget.category) : [],
              budgeted: minor(budget.amount), actual: status[:missing].to_i.positive? ? nil : minor(status[:spent])}
          end
        end
        lines.values.sort_by { |line| [line[:periodStart], line[:category].join("/")] }
      end

      def recurring_items
        rules = @user.finance_recurring_rules.where(paused: false).to_a.select { |rule| %w[income expense].include?(rule.template["kind"]) }
        return nil if rules.empty?
        accounts = @user.finance_bank_accounts.index_by(&:id)
        tree = CategoryTree.new(@user, seed_defaults: false)
        sheet = Fx::Store.new.latest(on: @today)
        rules.map do |rule|
          t = rule.template
          per_occurrence = occurrence_amount(t, rule)
          account = accounts[t["account_id"].to_i]
          monthly = if per_occurrence && account && PER_MONTH[rule.frequency]
            converted = Fx::Valuation.new(snapshot: sheet, on: @today).convert(amount: per_occurrence.abs, from: account.currency, to: currency)[:converted_amount]
            converted && minor(BigDecimal(converted) * PER_MONTH.fetch(rule.frequency) / [rule.interval.to_i, 1].max)
          end
          @notes << "recurring_unknown_amounts" if monthly.nil?
          {name: rule.name, category: t["category"].present? ? tree.path_names(t["category"]) : [], cadence: (rule.interval.to_i > 1) ? "#{rule.frequency}/#{rule.interval}" : rule.frequency,
           monthlyAmount: monthly, nextDue: rule.next_on&.iso8601, kind: t["kind"]}
        end
      end

      # RecurringSummary's per-occurrence rules: unknown → nil, estimated → midpoint, else the template amount.
      def occurrence_amount(template, rule)
        number = ->(value) { ((v = BigDecimal(value.to_s, exception: false)) && v.finite?) ? v : nil }
        case rule.amount_kind
        when "unknown" then nil
        when "estimated"
          min, max = number.call(template["estimated_min"]), number.call(template["estimated_max"])
          (min && max) ? (min + max) / 2 : number.call(template["amount"])
        else number.call(template["amount"])
        end
      end

      # The reference rate of each foreign currency in the window on the as-of day (desktop localFacts#rates):
      # an audit list only. Entries were converted at their own date's rate; the engine says so in its notes.
      def exchange_rates(transactions)
        foreign = transactions.map { |t| t[:originalCurrency] }.uniq.reject { |code| code == currency }.sort
        return [] if foreign.empty?
        sheet = Fx::Store.new.latest(on: last_day)
        return [] unless sheet
        valuation = Fx::Valuation.new(snapshot: sheet, on: last_day)
        foreign.filter_map do |from|
          result = valuation.convert(amount: "1", from: from, to: currency)
          next if result[:converted_amount].nil?
          {from: from, to: currency, rate: (result[:rate] || result[:converted_amount]).to_s, on: sheet.effective_on.iso8601, source: sheet.provider.to_s}
        end
      end

      def features
        list = []
        list << "budgets" if @user.finance_budgets.exists?
        list << "recurring" if @user.finance_recurring_rules.exists?
        list << "projects" if Project.where(user_id: @user.id).exists?
        list
      end
    end
  end
end
