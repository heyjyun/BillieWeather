module Finance
  # Review lists for decisions only a person can make:
  # - income that is probably not income (a refund or a card repayment counted as income before kinds
  #   existed, P0-2); one click reclassifies, nothing changes on its own;
  # - possible duplicates found while importing (P0-3): keep both, or move the copy to the trash.
  class ReviewsController < BaseController
    def income
      @suspects = suspect_income.first(300)
    end

    def reclassify
      entry = current_user.finance_transactions.live.find(params[:id])
      kind = params[:kind].presence_in(%w[refund card_payment transfer income])
      return redirect_to finance_review_income_path, alert: ledger_errors("kind_invalid") unless kind
      attrs = {kind: kind}
      attrs[:category] = Transaction::UNCATEGORIZED if kind == "refund" && Transaction.income_category?(current_user.id, entry.category)
      ledger.update(entry, attrs)
      redirect_to finance_review_income_path, notice: I18n.t("billie.ledger.review.reclassified", kind: I18n.t("billie.ledger.kinds.#{kind}"))
    end

    def duplicates
      @links = current_user.finance_transaction_links.suggested.where(link_type: "duplicate_of")
        .includes(:from_transaction, :to_transaction).order(id: :desc).limit(300).to_a
        .select { |link| link.from_transaction&.deleted_at.nil? && link.to_transaction }
    end

    def resolve_duplicate
      link = current_user.finance_transaction_links.where(link_type: "duplicate_of").find(params[:id])
      if params[:decision] == "duplicate"
        ledger.delete(link.from_transaction)
        link.update!(status: "confirmed", decided_by: "user")
        notice = I18n.t("billie.ledger.review.duplicate_removed")
      else
        link.update!(status: "rejected", decided_by: "user")
        notice = I18n.t("billie.ledger.review.duplicate_kept")
      end
      audit!("update", link, {"status" => "suggested"}, {"status" => link.status}, summary: link.from_transaction.description)
      redirect_to finance_review_duplicates_path, notice: notice
    end

    # SEM-3/6/7 (ADR-009): rows whose meaning a person should confirm. Computed on demand, flag-gated, writes nothing.
    def semantic
      return head(:not_found) unless SemanticsV3.enabled?("semv3_review_queue")
      @rows = SemanticQueue.call(current_user)
      @suggester = RefundLinkSuggester.new(current_user)
      @links_enabled = SemanticsV3.enabled?("semv3_reimbursement_links")
      @split_enabled = SemanticsV3.enabled?("semv3_loan_split_preview")
      @loan = loan_for_preview if @split_enabled
      @linked = linked_reimbursements if @links_enabled
    end

    def link_reimbursement
      return head(:not_found) unless SemanticsV3.enabled?("semv3_review_queue") && SemanticsV3.enabled?("semv3_reimbursement_links")
      RefundLinkSuggester.new(current_user).confirm!(entry_id: params[:id], expense_id: params[:expense_id])
      redirect_to finance_review_semantic_path, notice: I18n.t("billie.ledger.semantic.linked_notice")
    rescue RefundLinkSuggester::Invalid => error
      redirect_to finance_review_semantic_path, alert: I18n.t("billie.ledger.semantic.error", code: error.message)
    end

    def reject_reimbursement
      return head(:not_found) unless SemanticsV3.enabled?("semv3_review_queue") && SemanticsV3.enabled?("semv3_reimbursement_links")
      RefundLinkSuggester.new(current_user).reject!(entry_id: params[:id], expense_id: params[:expense_id])
      redirect_to finance_review_semantic_path, notice: I18n.t("billie.ledger.semantic.rejected_notice")
    rescue RefundLinkSuggester::Invalid => error
      redirect_to finance_review_semantic_path, alert: I18n.t("billie.ledger.semantic.error", code: error.message)
    end

    def unlink_reimbursement
      return head(:not_found) unless SemanticsV3.enabled?("semv3_review_queue") && SemanticsV3.enabled?("semv3_reimbursement_links")
      RefundLinkSuggester.new(current_user).unlink!(entry_id: params[:id])
      redirect_to finance_review_semantic_path, notice: I18n.t("billie.ledger.semantic.unlinked_notice")
    rescue RefundLinkSuggester::Invalid => error
      redirect_to finance_review_semantic_path, alert: I18n.t("billie.ledger.semantic.error", code: error.message)
    end

    private

    # The one loan account with terms, when exactly one exists: the preview never guesses between loans.
    def loan_for_preview
      loans = current_user.finance_bank_accounts.where(account_type: "loan", archived_at: nil).select { |account| LoanTerms.exists?(user_id: current_user.id, bank_account_id: account.id) }
      loans.one? ? loans.first : nil
    end

    # Confirmed reimbursement links made on this page, newest first, that can still be undone.
    def linked_reimbursements
      links = current_user.finance_transaction_links.confirmed.where(link_type: "refund_of").includes(:from_transaction, :to_transaction).order(id: :desc).limit(200).to_a
      done = AuditEvent.where(user_id: current_user.id, action: "link", subject_type: "Transaction").order(id: :desc).limit(500).filter_map { |event| event.undo_data.is_a?(Hash) && event.undo_data["link_id"] }.to_set
      links.select { |link| done.include?(link.id) && link.from_transaction && link.to_transaction }.first(20)
    end

    def suspect_income
      current_user.finance_transactions.live.where(kind: "income").where.not("jsonb_exists(user_locked_fields, 'kind')")
        .includes(:bank_account, statement: :bank_account).order(booked_on: :desc).to_a.filter_map do |entry|
          suggested = Domain.suspect_income(kind: entry.kind, amount: entry.amount, account_type: entry.account_type, description: entry.original_description)
          [entry, suggested] if suggested
        end
    end
  end
end
