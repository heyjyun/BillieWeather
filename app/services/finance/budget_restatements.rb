module Finance
  # Versioned corrections of closed budget periods (NIGHTLY_REVIEW F4, owner decision O4;
  # docs/architecture/budget-engine.md §10). `.plan` is the Ruby twin of planRestatements in
  # packages/finance-core/src/budget/restatement.ts (shared fixture budget-restatements.json).
  #
  # A closed finance_budget_periods row is never edited. #restate re-measures each closed period with the
  # period's own basis (the scope, rollover policy and currency recorded when it closed, so a later edit of the
  # budget never restates its past) and appends a Finance::BudgetPeriodRestatement when the ledger now says
  # something else. Finance::BudgetClosePolicy decides whether the restatement counts (applied) or is only on
  # record. Running it again with nothing new writes nothing.
  class BudgetRestatements
    # Closed periods re-checked per budget and run, newest last. Older periods keep their figures.
    LOOKBACK = 24
    EVIDENCE_LIMIT = 50

    # periods: chronological [{key:, from:, to:, planned:, carried_in:, spent:, carry_out:, measured:, rollover:,
    # last_recorded: {spent:, carried_in:, applied:}}] with the EFFECTIVE figures; measured nil = no basis, never
    # restated. Returns [{key:, from:, reason: "data"|"carry_chain", applied:, previous: {...}, spent:,
    # carried_in:, carry_out:, upstream:}].
    def self.plan(periods, policy)
      applied = BudgetClosePolicy.applies_restatements?(policy)
      previous = nil
      periods.each_with_object([]) do |period, out|
        if period[:measured].nil?
          previous = {to: period[:to], carry_out: period[:carry_out].to_d, restated: false, key: period[:key]}
          next
        end
        contiguous = previous && previous[:to] && previous[:to] + 1 == period[:from]
        chained = applied && contiguous && previous[:restated]
        carried_in = chained ? previous[:carry_out] : period[:carried_in].to_d
        spent = period[:measured].to_d
        carry_out = period[:carry_out].to_d
        restated = false
        if spent != period[:spent].to_d || carried_in != period[:carried_in].to_d
          corrected = BudgetRollover.compute({planned: period[:planned], carried_in: carried_in, spent: spent}, period[:rollover])[:carry]
          recorded = period[:last_recorded]
          unless recorded && recorded[:applied] == applied && recorded[:spent].to_d == spent && recorded[:carried_in].to_d == carried_in
            out << {key: period[:key], from: period[:from], reason: (spent != period[:spent].to_d) ? "data" : "carry_chain", applied: applied,
                    previous: {spent: period[:spent].to_d, carried_in: period[:carried_in].to_d, carry_out: period[:carry_out].to_d},
                    spent: spent, carried_in: carried_in, carry_out: corrected, upstream: chained ? previous[:key] : nil}
          end
          if applied
            carry_out = corrected
            restated = true
          end
        end
        previous = {to: period[:to], carry_out: carry_out, restated: restated, key: period[:key]}
      end
    end

    def initialize(user, tree: Finance::CategoryTree.new(user), policy: BudgetClosePolicy.current, now: Time.current)
      @user, @tree, @policy, @now = user, tree, policy, now
    end

    # Appends the restatements this budget's closed periods need. Returns the new rows, oldest period first.
    def restate(budget, lookback: LOOKBACK)
      return [] unless BudgetPeriod.available? && BudgetPeriod.restatable?
      budget.with_lock do
        # Only the latest `lookback` periods are loaded (a daily budget's history grows without limit).
        rows = BudgetPeriod.where(budget_id: budget.id).closed.reorder(starts_on: :desc).limit(lookback).includes(:restatements).to_a.reverse
        measured = rows.to_h { |row| [row.id, measure(row)] }
        inputs = rows.map do |row|
          last = row.restatements.last
          {key: row.id, from: row.starts_on, to: row.ends_on, planned: row.planned_amount, carried_in: row.effective_carried_in,
           spent: row.effective_spent, carry_out: row.effective_carry_out, measured: measured[row.id]&.fetch(:spent),
           rollover: row.basis.to_h["rollover_policy"],
           last_recorded: last && {spent: last.spent, carried_in: last.carried_in, applied: last.applied}}
        end
        by_id = rows.index_by(&:id)
        created = {}
        self.class.plan(inputs, @policy).each do |item|
          row = by_id.fetch(item[:key])
          created[row.id] = record(row, item, measured[row.id], created[item[:upstream]])
        end
        # finance_budgets is the table the "planning changed" signal watches (lib/billie_finance_signal.rb). A
        # difference that is only on record (applied = false) changes no figure, so it signals nothing.
        budget.touch if created.values.any?(&:applied)
        created.values
      end
    end

    private

    # What the ledger says now for a closed period, with the period's own basis. nil without a basis.
    def measure(row)
      basis = row.basis
      return nil unless basis.is_a?(Hash) && basis["scope"].is_a?(Hash) && row.ends_on
      spending = scopes.spending(basis["scope"], currency: basis["currency"].presence || row.currency, window: row.window)
      {spent: spending[:spent].round(2), unconverted: spending[:missing_ids].size}
    end

    def scopes = @scopes ||= BudgetScopes.new(@user, tree: @tree)

    def record(row, item, measured, upstream)
      last = row.restatements.last
      reason, trigger = (item[:reason] == "carry_chain") ? ["carry_chain", {}] : evidence(row, last)
      if upstream
        trigger = trigger.merge("upstream" => {"period_id" => upstream.budget_period_id, "starts_on" => upstream.budget_period.starts_on.iso8601, "version" => upstream.version})
      end
      BudgetPeriodRestatement.create!(budget_period: row, budget_id: row.budget_id, user_id: row.user_id, version: (last&.version || 0) + 1,
        reason: reason, policy: @policy[:mode], applied: item[:applied],
        previous_spent: item[:previous][:spent], previous_carried_in: item[:previous][:carried_in], previous_carry_out: item[:previous][:carry_out],
        previous_unconverted_count: row.effective_unconverted_count,
        spent: item[:spent], carried_in: item[:carried_in], carry_out: item[:carry_out], unconverted_count: measured[:unconverted],
        trigger: trigger.merge("measured_at" => @now.utc.iso8601), created_at: @now)
    end

    # Why the figure moved, from what the ledger can still show: entries that entered the window after the last
    # measurement (a late import), entries in the window edited since, or neither (the entry is gone, a category
    # was moved in the tree, a missing exchange rate arrived).
    def evidence(row, last)
      since = last&.created_at || row.closed_at || row.created_at
      late = scopes.relation(row.basis["scope"], window: row.window).where("finance_transactions.created_at > ?", since)
      changed = Transaction.where(user_id: row.user_id, booked_on: row.starts_on..row.ends_on)
        .where("finance_transactions.updated_at > ? AND finance_transactions.created_at <= ?", since, since)
      late_ids = late.order(:id).limit(EVIDENCE_LIMIT).pluck(:id)
      changed_ids = changed.order(:id).limit(EVIDENCE_LIMIT).pluck(:id)
      reason = if late_ids.any? then "late_transactions"
      elsif changed_ids.any? then "transaction_corrections"
      else "reclassification"
      end
      [reason, {"since" => since.utc.iso8601, "late_transaction_ids" => late_ids, "late_transaction_count" => late.count,
                "statement_ids" => late.where.not(statement_id: nil).distinct.limit(EVIDENCE_LIMIT).pluck(:statement_id).sort,
                "changed_transaction_ids" => changed_ids, "changed_transaction_count" => changed.count}]
    end
  end
end
