module Finance
  # Accounts receivable management: create, edit, record (partial) payments, set a collection hold,
  # write off (explicit), delete. Every lookup is scoped to the signed-in person; every change is
  # audited (Finance::AuditEvent).
  class ReceivableInvoicesController < BaseController
    FIELDS = %w[customer_id number currency amount issued_on due_on collection_hold_until hold_reason note].freeze

    before_action { head :not_found unless Receivables.enabled? }
    before_action :load_invoice, only: [:edit, :update, :destroy, :payment, :write_off, :promise, :promise_missed, :hold, :release_hold, :recommendation]

    RECOMMENDATION_EVENTS = {"accepted" => "recommendation_accepted", "dismissed" => "recommendation_dismissed",
                             "executed" => "collection_action_executed"}.freeze

    def new
      @invoice = ReceivableInvoice.new(user: current_user, currency: @profile.currency, issued_on: finance_today, due_on: finance_today + 30)
    end

    def create
      @invoice = ReceivableInvoice.new(invoice_params.merge(user: current_user))
      @invoice.customer = customer_from_params
      if @invoice.customer&.valid? && @invoice.save
        audit!("create", @invoice, {}, audit_values(@invoice, FIELDS), summary: @invoice.display_name)
        redirect_to finance_receivables_path, notice: t("billie.receivables.flash.saved")
      else
        render :new, status: :unprocessable_entity
      end
    end

    def edit
    end

    def update
      before = nil
      customer = customer_from_params if params.dig(:receivable_invoice, :customer_name).present?
      saved = ReceivableInvoice.transaction do
        # Under the row lock, as record_payment! is: amount_covers_payments compares the new amount with the payments
        # as they stand, not with a copy a concurrent payment has already outdated.
        @invoice.lock!
        before = audit_values(@invoice, FIELDS)
        @invoice.assign_attributes(invoice_params)
        @invoice.customer = customer if customer
        (@invoice.customer&.valid? && @invoice.save && (@invoice.refresh_status! || true)) || raise(ActiveRecord::Rollback)
      end
      if saved
        audit!("update", @invoice, before, audit_values(@invoice, FIELDS), summary: @invoice.display_name)
        redirect_to finance_receivables_path, notice: t("billie.receivables.flash.saved")
      else
        render :edit, status: :unprocessable_entity
      end
    end

    def payment
      # The form carries a client_request_id generated when the page was rendered, so a double click or a browser
      # re-submit of the same form records one payment (and one audit event), not two (PWA-156).
      values = params.require(:payment).permit(:amount, :received_on, :note, :ledger_transaction_id, :client_request_id)
      payment = @invoice.record_payment!(amount: values[:amount], received_on: values[:received_on].presence || finance_today, note: values[:note],
        ledger_transaction_id: values[:ledger_transaction_id].presence, client_request_id: values[:client_request_id].presence)
      unless payment.replayed?
        audit!("create", payment, {}, audit_values(payment, %w[invoice_id amount received_on ledger_transaction_id]), summary: @invoice.display_name)
      end
      redirect_to finance_receivables_path, notice: t("billie.receivables.flash.payment_recorded")
    rescue ActiveRecord::RecordNotUnique, ActiveRecord::InvalidForeignKey
      redirect_to finance_receivables_path, alert: t("billie.receivables.errors.invalid_transaction")
    rescue ActiveRecord::RecordInvalid => error
      key = (error.record.errors.include?(:ledger_transaction) || error.record.errors.include?(:ledger_transaction_id)) ? :invalid_transaction : :generic
      redirect_to finance_receivables_path, alert: t("billie.receivables.errors.#{key}")
    rescue ReceivableInvoice::InvalidOperation => error
      redirect_to finance_receivables_path, alert: t("billie.receivables.errors.#{error.message}", default: t("billie.receivables.errors.generic"))
    end

    # Explicit write-off: requires the confirmation box, records actual bad debt.
    def write_off
      unless params[:confirm].to_s == "1"
        return redirect_to(finance_receivables_path, alert: t("billie.receivables.errors.confirm_write_off"))
      end
      before = audit_values(@invoice, %w[status written_off_on written_off_amount write_off_reason])
      @invoice.write_off!(on: params[:written_off_on].presence || finance_today, reason: params[:reason])
      audit!("update", @invoice, before, audit_values(@invoice, %w[status written_off_on written_off_amount write_off_reason]), summary: @invoice.display_name)
      redirect_to finance_receivables_path, notice: t("billie.receivables.flash.written_off")
    rescue ReceivableInvoice::InvalidOperation => error
      redirect_to finance_receivables_path, alert: t("billie.receivables.errors.#{error.message}", default: t("billie.receivables.errors.generic"))
    end

    # Records that the customer promised to pay by a date (Collection Assistant / Invoice
    # Intelligence drawer outcome action). Never inferred automatically.
    def promise
      values = params.require(:promise).permit(:on, :amount, :note)
      before = audit_values(@invoice, %w[promised_payment_on promised_payment_amount])
      @invoice.record_payment_promise!(on: values[:on], amount: values[:amount].presence, note: values[:note])
      audit!("update", @invoice, before, audit_values(@invoice, %w[promised_payment_on promised_payment_amount]), summary: @invoice.display_name)
      redirect_to finance_receivables_path, notice: t("billie.receivables.flash.promise_recorded")
    rescue ReceivableInvoice::InvalidOperation => error
      redirect_to finance_receivables_path, alert: t("billie.receivables.errors.#{error.message}", default: t("billie.receivables.errors.generic"))
    end

    # The person marks a promise as not kept. (The daily outcome sweep also does this once the
    # promised date has passed; this lets a person record it immediately instead of waiting.)
    def promise_missed
      before = audit_values(@invoice, %w[promised_payment_on promised_payment_amount])
      @invoice.payment_promise_missed!
      audit!("update", @invoice, before, audit_values(@invoice, %w[promised_payment_on promised_payment_amount]), summary: @invoice.display_name)
      redirect_to finance_receivables_path, notice: t("billie.receivables.flash.promise_missed")
    rescue ReceivableInvoice::InvalidOperation => error
      redirect_to finance_receivables_path, alert: t("billie.receivables.errors.#{error.message}", default: t("billie.receivables.errors.generic"))
    end

    # Disputed / on hold: a temporary collection hold, never bad debt on its own.
    def hold
      values = params.require(:hold).permit(:reason, :until)
      before = audit_values(@invoice, %w[hold_reason collection_hold_until])
      @invoice.place_on_hold!(reason: values[:reason], until_date: values[:until])
      audit!("update", @invoice, before, audit_values(@invoice, %w[hold_reason collection_hold_until]), summary: @invoice.display_name)
      redirect_to finance_receivables_path, notice: t("billie.receivables.flash.on_hold")
    rescue ReceivableInvoice::InvalidOperation => error
      redirect_to finance_receivables_path, alert: t("billie.receivables.errors.#{error.message}", default: t("billie.receivables.errors.generic"))
    end

    # Collection Assistant action tracking: records what the person actually did with one of
    # Finance::Receivables::Actions' suggestions (accept/dismiss the suggestion, or mark that they
    # executed it outside the app, e.g. "I called the customer"). BillieWeather never sends anything
    # or performs the action itself -- this only logs the person's own decision, via the same
    # append-only Finance::ReceivableCollectionEvent timeline the rest of the closed loop uses, which
    # is what feeds the existing BAIE learning worker (accepted is a confirmation signal, dismissed is
    # deliberately neutral per the event model's own NEUTRAL_KINDS, executed is informational only).
    def recommendation
      kind = RECOMMENDATION_EVENTS[params[:response].to_s]
      action_key = params[:action_key].to_s
      unless kind && Receivables::Actions::KEYS.include?(action_key)
        return redirect_to(finance_receivables_path, alert: t("billie.receivables.errors.generic"))
      end
      Finance::ReceivableCollectionEvent.record!(@invoice, kind, metadata: {action: action_key}, source: "user")
      redirect_to finance_receivables_path, notice: t("billie.receivables.flash.recommendation_recorded")
    end

    def release_hold
      before = audit_values(@invoice, %w[hold_reason collection_hold_until])
      @invoice.release_hold!
      audit!("update", @invoice, before, audit_values(@invoice, %w[hold_reason collection_hold_until]), summary: @invoice.display_name)
      redirect_to finance_receivables_path, notice: t("billie.receivables.flash.hold_released")
    rescue ReceivableInvoice::InvalidOperation => error
      redirect_to finance_receivables_path, alert: t("billie.receivables.errors.#{error.message}", default: t("billie.receivables.errors.generic"))
    end

    def destroy
      before = audit_values(@invoice, FIELDS + %w[status])
      ReceivableInvoice.transaction do
        @invoice.payments.delete_all
        @invoice.destroy!
      end
      audit!("delete", @invoice, before, {}, summary: @invoice.display_name)
      redirect_to finance_receivables_path, notice: t("billie.receivables.flash.deleted")
    end

    private

    def load_invoice
      @invoice = ReceivableInvoice.for_user(current_user).find(params[:id])
    end

    def invoice_params
      params.require(:receivable_invoice).permit(:number, :currency, :amount, :issued_on, :due_on, :collection_hold_until, :hold_reason, :note)
        .to_h.transform_values(&:presence)
    end

    def customer_from_params
      name = params.dig(:receivable_invoice, :customer_name).to_s.squish
      return ReceivableCustomer.new(user: current_user, name: name).tap(&:validate) if name.blank?
      ReceivableCustomer.named!(current_user, name)
    rescue ActiveRecord::RecordInvalid => error
      error.record
    end
  end
end
