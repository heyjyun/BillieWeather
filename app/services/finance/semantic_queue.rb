module Finance
  # SEM-3 (ADR-009): the rows whose meaning a person should confirm, computed on demand from SemanticReview. Nothing is
  # stored and nothing is written. Locked rows (category or kind), excluded rows and rows with a confirmed link never appear.
  class SemanticQueue
    Row = Data.define(:entry, :reasons)

    def self.call(user, limit: 2000, max_rows: 300)
      new(user).rows(limit: limit, max_rows: max_rows)
    end

    def initialize(user)
      @user = user
    end

    def rows(limit: 2000, max_rows: 300)
      base = AccountContext.for_user(@user)
      entries = Transaction.live.where(user_id: @user.id, excluded: false)
        .where.not("jsonb_exists(user_locked_fields, 'category')").where.not("jsonb_exists(user_locked_fields, 'kind')")
        .includes(:bank_account).order(booked_on: :desc, id: :desc).limit(limit).to_a
      ids = entries.map(&:id)
      confirmed = TransactionLink.confirmed.where(user_id: @user.id).where("from_transaction_id IN (:ids) OR to_transaction_id IN (:ids)", ids: ids).pluck(:from_transaction_id, :to_transaction_id, :link_type)
      linked = confirmed.flat_map { |from, to, _type| [from, to] }.to_set
      refund_linked = confirmed.select { |_from, _to, type| type == "refund_of" }.map(&:first).to_set
      result = []
      entries.each do |entry|
        account = entry.bank_account
        context = AccountContext.new(account_type: account&.account_type, account_subtype: account&.account_subtype, has_cash_account: base.has_cash_account?,
          payment_apps: base.payment_apps, loans: base.loans)
        reasons = SemanticReview.call({"description" => entry.original_description, "amount" => entry.amount, "account_type" => account&.account_type, "kind" => entry.kind,
          "locked_fields" => entry.user_locked_fields, "link_confirmed" => linked.include?(entry.id), "refund_linked" => refund_linked.include?(entry.id)}, account_context: context)
        result << Row.new(entry: entry, reasons: reasons) if reasons.any?
        break if result.size >= max_rows
      end
      result
    end
  end
end
