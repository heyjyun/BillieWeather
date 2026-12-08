module Finance
  # SEM-7 (ADR-009 OD-S3, semv3_reimbursement_links): suggestions that tie a reimbursement (money in filed as income)
  # to the expense it repays, and the person-confirmed action that nets it.
  #
  #   candidates(entry)   computed, never stored: earlier expenses (<= 90 days before, any of the person's accounts)
  #                       that still have room for the whole reimbursement, best match first, at most 5.
  #   confirm!            the person's explicit action. The row becomes kind `refund` in the expense's category and a
  #                       confirmed `refund_of` link is written, in one audited step (audit action "link").
  #   unlink!             undoes exactly that: the link is removed and kind/category/locks are restored from the audit
  #                       record (audit action "unlink"), refused when the row changed after the confirmation.
  # Never touches another person's rows, locked rows, or a row that already has a refund link. Many reimbursements
  # may repay one expense, within `Domain.refundable`. Nothing here runs on its own.
  class RefundLinkSuggester
    Invalid = Class.new(StandardError)
    Candidate = Data.define(:expense, :remaining, :score)
    WINDOW_DAYS = 90
    MAX_CANDIDATES = 5
    RESTORED = %w[kind category category_source user_locked_fields merchant_id project_id].freeze

    def initialize(user)
      @user = user
    end

    def candidates(entry)
      return [] unless eligible?(entry)
      amount = entry.amount.to_d
      rejected = TransactionLink.where(user_id: @user.id, link_type: "refund_of", status: "rejected", from_transaction_id: entry.id).pluck(:to_transaction_id)
      expenses = Transaction.live.where(user_id: @user.id, kind: "expense").where("amount < 0")
        .where(booked_on: (entry.booked_on - WINDOW_DAYS)..entry.booked_on).where.not(id: rejected).includes(:bank_account, :statement).limit(500).to_a
        .select { |expense| same_currency?(entry, expense) }
      refunded = refunded_by_expense(expenses.map(&:id))
      words = tokens(entry.original_description.presence || entry.description)
      expenses.filter_map do |expense|
        remaining = Domain.refundable(expense.amount, [refunded[expense.id] || 0])
        next if remaining < amount
        score = 0.0
        score += 3 if remaining == amount && expense.amount.abs == amount
        score += 1 - ((entry.booked_on - expense.booked_on).abs / WINDOW_DAYS.to_f)
        score += [(words & tokens(expense.description)).size, 2].min
        score += 1 if expense.tax_review || expense.project_id
        Candidate.new(expense: expense, remaining: remaining, score: score.round(3))
      end.sort_by { |candidate| [-candidate.score, -candidate.expense.id] }.first(MAX_CANDIDATES)
    end

    def confirm!(entry_id:, expense_id:)
      User.find(@user.id).with_lock do
        entry = Transaction.live.where(user_id: @user.id).find_by(id: entry_id) or raise Invalid, "not_found"
        expense = Transaction.live.where(user_id: @user.id).find_by(id: expense_id) or raise Invalid, "not_found"
        raise Invalid, "not_eligible" unless eligible?(entry)
        raise Invalid, "not_an_expense" unless expense.kind == "expense" && expense.amount.negative?
        raise Invalid, "currency_mismatch" unless same_currency?(entry, expense)
        amount = entry.amount.to_d
        raise Invalid, "refund_too_large" if Domain.refundable(expense.amount, [refunded_by_expense([expense.id])[expense.id] || 0]) < amount
        before = snapshot(entry)
        entry.kind = "refund"
        entry.category = expense.category
        entry.category_source = "user"
        entry.merchant ||= expense.merchant
        entry.project ||= expense.project
        entry.lock_fields!("category", "kind")
        entry.save!
        # A pair the person rejected earlier is reused (and upgraded), never inserted twice.
        link = TransactionLink.find_or_initialize_by(user_id: @user.id, link_type: "refund_of", from_transaction_id: entry.id, to_transaction_id: expense.id)
        link.assign_attributes(amount: amount, status: "confirmed", decided_by: "user")
        link.save!
        after = snapshot(entry)
        AuditEvent.record!(user: @user, action: "link", subject: entry, actor: "user", summary: entry.description,
          changes: {"before" => changed(before, after, :first), "after" => changed(before, after, :last)}, undo: {"link_id" => link.id, "expense_id" => expense.id, "before" => before, "after" => after})
        Profile.where(user_id: @user.id).touch_all
        link
      end
    rescue ActiveRecord::RecordInvalid, ActiveRecord::RecordNotUnique
      raise Invalid, "invalid_link"
    end

    # Dismisses a suggestion. Only creates or touches a suggested/rejected link: a confirmed link is never changed here
    # (undo it with #unlink!). Audited, under the same per-person lock as confirm!.
    def reject!(entry_id:, expense_id:)
      User.find(@user.id).with_lock do
        entry = Transaction.live.where(user_id: @user.id).find_by(id: entry_id) or raise Invalid, "not_found"
        expense = Transaction.live.where(user_id: @user.id).find_by(id: expense_id) or raise Invalid, "not_found"
        link = TransactionLink.find_or_initialize_by(user_id: @user.id, link_type: "refund_of", from_transaction_id: entry.id, to_transaction_id: expense.id)
        raise Invalid, "already_linked" if link.persisted? && link.status == "confirmed"
        raise Invalid, "already_linked" if TransactionLink.confirmed.where(user_id: @user.id, link_type: "refund_of", from_transaction_id: entry.id).exists?
        before = link.persisted? ? {"status" => link.status} : {}
        link.assign_attributes(status: "rejected", decided_by: "user", amount: entry.amount.to_d.abs)
        link.save!
        AuditEvent.record!(user: @user, action: "update", subject: link, actor: "user", summary: entry.description,
          changes: {"before" => before, "after" => {"status" => "rejected", "link_type" => "refund_of"}})
        link
      end
    rescue ActiveRecord::RecordInvalid, ActiveRecord::RecordNotUnique
      raise Invalid, "invalid_link"
    end

    def unlink!(entry_id:)
      User.find(@user.id).with_lock do
        entry = Transaction.where(user_id: @user.id).find_by(id: entry_id) or raise Invalid, "not_found"
        link = TransactionLink.confirmed.where(user_id: @user.id, link_type: "refund_of", from_transaction_id: entry.id).first or raise Invalid, "no_link"
        event = AuditEvent.where(user_id: @user.id, action: "link", subject_type: "Transaction", subject_id: entry.id.to_s).order(id: :desc)
          .detect { |candidate| candidate.undo_data.is_a?(Hash) && candidate.undo_data["link_id"] == link.id } or raise Invalid, "not_undoable"
        undo = event.undo_data
        raise Invalid, "changed_since" unless snapshot(entry).slice(*undo["after"].keys) == undo["after"]
        current = snapshot(entry)
        undo["before"].each { |field, value| entry.public_send("#{field}=", value) }
        link.destroy!
        entry.save!(validate: false)
        AuditEvent.record!(user: @user, action: "unlink", subject: entry, actor: "user", summary: entry.description,
          changes: {"before" => changed(current, snapshot(entry), :first), "after" => changed(current, snapshot(entry), :last)})
        Profile.where(user_id: @user.id).touch_all
        entry
      end
    end

    private

    # Money in filed as income, a person has not already decided, with no refund link yet.
    def eligible?(entry)
      entry.user_id == @user.id && entry.deleted_at.nil? && entry.superseded_by_id.nil? && entry.kind == "income" && entry.amount.to_d.positive? &&
        (Array(entry.user_locked_fields) & %w[category kind]).empty? &&
        !TransactionLink.where(user_id: @user.id, link_type: "refund_of", from_transaction_id: entry.id, status: "confirmed").exists?
    end

    # Amounts are only comparable in one denomination (as Ledger#create_single requires of a refund target).
    def same_currency?(entry, expense)
      entry.denominated_currency.present? && entry.denominated_currency == expense.denominated_currency
    end

    def refunded_by_expense(ids)
      TransactionLink.confirmed.joins(:from_transaction).where(link_type: "refund_of", user_id: @user.id, to_transaction_id: ids,
        finance_transactions: {deleted_at: nil, superseded_by_id: nil}).group(:to_transaction_id).sum("finance_transactions.amount")
    end

    def snapshot(entry)
      entry.attributes.slice(*RESTORED).transform_values { |value| value.is_a?(Array) ? value : value }
    end

    def changed(before, after, side)
      keys = (before.keys | after.keys).reject { |key| before[key] == after[key] }
      (side == :first ? before : after).slice(*keys)
    end

    def tokens(text)
      text.to_s.downcase.scan(/[\p{L}]{4,}/).uniq - %w[reimb reimbursement payment transfer deposit expense report]
    end
  end
end
