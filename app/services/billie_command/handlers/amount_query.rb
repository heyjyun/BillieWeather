module BillieCommand
  module Handlers
    # spending.query / income.query: totals counted exactly like the dashboard (Finance::Snapshot rules:
    # excluded rows and transfers never count; refunds reduce spending), valued in the base currency with
    # Finance::Fx::LedgerValues. A total with unvalued foreign rows is reported as incomplete, never as 0.
    class AmountQuery < Base
      def self.sign = raise(NotImplementedError)

      def run(step, project: nil)
        params = step.params
        from, to, preset = params["period"] || Values.period("period", "this_month", today)
        category = nil
        if params["category"]
          category = resolver.category(params["category"])
          return Outcome.new(clarifications: [clarification("category", "category_unknown", options: resolver.category_options(params["category"]))]) unless category
        end
        rows = scope(params["query"], category, from, to)
        rows = rows.where(project_id: project.id) if project
        values = Finance::Fx::LedgerValues.new(currency: base_currency)
        total = values.sum(rows)
        missing = values.missing_ids.size
        total = -total if self.class.sign.negative?
        card = {type: "query", metric: self.class.metric, currency: base_currency, period: period_card([from, to, preset]), category: category,
                category_label: category && category_label(category), query: params["query"], count: rows.count,
                amount: (missing.zero? ? money(total) : nil), known_amount: (missing.zero? ? nil : money(total)), missing: missing,
                url: url(:finance_transactions, start_date: from&.iso8601, end_date: to.iso8601, category: category, search: params["query"]).then { |u| u }}
        card[:breakdown] = breakdown(rows, params["group_by"], from, to) if %w[month category].include?(params["group_by"])
        Outcome.new(card: card.compact)
      end

      private

      def scope(query, category, from, to)
        rows = Finance::Transaction.included.where(user_id: user.id, booked_on: (from || Date.new(1900))..to)
        rows = self.class.sign.negative? ? rows.expense_kind : rows.income_kind
        rows = rows.where(category: Finance::CategoryTree.new(user).subtree(category).presence || [category]) if category
        rows = rows.where("description ILIKE ?", "%#{Finance::Transaction.sanitize_sql_like(query)}%") if query
        rows
      end

      def breakdown(rows, group_by, from, to)
        groups = if group_by == "month"
          start = (from || rows.minimum(:booked_on) || to).beginning_of_month
          months = []
          month = start
          while month <= to && months.size < 24
            months << month
            month = month.next_month
          end
          months.map { |m| [m.strftime("%Y-%m"), rows.where(booked_on: m..[m.end_of_month, to].min)] }
        else
          rows.distinct.pluck(:category).first(30).map { |name| [name, rows.where(category: name)] }
        end
        groups.map do |key, scope|
          values = Finance::Fx::LedgerValues.new(currency: base_currency)
          sum = values.sum(scope)
          sum = -sum if self.class.sign.negative?
          {key: key, label: (group_by == "category") ? category_label(key) : key, amount: (values.missing_ids.empty? ? money(sum) : nil), count: scope.count}
        end.then { |list| (group_by == "category") ? list.sort_by { |row| -BigDecimal(row[:amount] || "0") }.first(12) : list }
      end
    end
  end
end
