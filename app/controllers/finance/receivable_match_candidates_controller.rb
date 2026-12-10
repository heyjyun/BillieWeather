module Finance
  # Review queue for Finance::Receivables::Reconciler's suggested payment matches
  # (Finance::ReceivableMatchCandidate). Automation only ever suggests; a person decides.
  class ReceivableMatchCandidatesController < BaseController
    before_action { head :not_found unless Receivables.enabled? }
    before_action :load_candidate

    def confirm
      before = audit_values(@candidate, %w[status])
      payment = @candidate.confirm!(decided_by: current_user)
      audit!("update", @candidate, before, audit_values(@candidate, %w[status]), summary: @candidate.invoice.display_name)
      audit!("create", payment, {}, audit_values(payment, %w[invoice_id amount received_on ledger_transaction_id]), summary: @candidate.invoice.display_name)
      redirect_to finance_receivables_path, notice: t("billie.receivables.flash.match_confirmed")
    rescue ReceivableMatchCandidate::InvalidOperation, ReceivableInvoice::InvalidOperation
      redirect_to finance_receivables_path, alert: t("billie.receivables.errors.generic")
    rescue ActiveRecord::RecordInvalid, ActiveRecord::RecordNotUnique
      # The ledger transaction is no longer usable (trashed, excluded, or linked elsewhere since the suggestion).
      redirect_to finance_receivables_path, alert: t("billie.receivables.errors.invalid_transaction")
    end

    def reject
      before = audit_values(@candidate, %w[status])
      @candidate.reject!(decided_by: current_user)
      audit!("update", @candidate, before, audit_values(@candidate, %w[status]), summary: @candidate.invoice.display_name)
      redirect_to finance_receivables_path, notice: t("billie.receivables.flash.match_rejected")
    rescue ReceivableMatchCandidate::InvalidOperation
      redirect_to finance_receivables_path, alert: t("billie.receivables.errors.generic")
    end

    def defer
      @candidate.defer!
      redirect_to finance_receivables_path, notice: t("billie.receivables.flash.match_deferred")
    rescue ReceivableMatchCandidate::InvalidOperation
      redirect_to finance_receivables_path, alert: t("billie.receivables.errors.generic")
    end

    # Undoes a confirmed match: reverses the payment it created and returns the candidate to the
    # review queue.
    def reverse
      before = audit_values(@candidate, %w[status])
      @candidate.reverse!(decided_by: current_user)
      audit!("update", @candidate, before, audit_values(@candidate, %w[status]), summary: @candidate.invoice.display_name)
      redirect_to finance_receivables_path, notice: t("billie.receivables.flash.match_reversed")
    rescue ReceivableMatchCandidate::InvalidOperation
      redirect_to finance_receivables_path, alert: t("billie.receivables.errors.generic")
    end

    private

    def load_candidate
      @candidate = ReceivableMatchCandidate.for_user(current_user).find(params[:id])
    end
  end
end
