module Finance
  # Reconciliation Center: receipts awaiting review, matched and unmatched records, discrepancies,
  # recently verified matches and statement balance checks (Finance::ReconciliationReport, read-only).
  class ReconciliationController < BaseController
    def show
      @pairs = TransferReview.new(current_user).candidates
      @report = ReconciliationReport.new(current_user, today: finance_today)
      @suspect_income = @report.suspect_income_count
      @duplicate_rows = current_user.finance_transaction_links.suggested.where(link_type: "duplicate_of").joins(:from_transaction)
        .where(finance_transactions: {deleted_at: nil, superseded_by_id: nil}).count
      # Entries awaiting the bank's settlement (multi-currency-ledger.md §5): suggested matches to confirm or reject,
      # and entries with no candidate, which take the bank amount by hand or post as entered.
      @settlement_review = Settlements::DeviceReview.new(current_user).page(before: params[:settlement_before], after: params[:settlement_after])
      @settlement_suggestions = Settlements::Reconciler.new(current_user).open_suggestions
      suggested = @settlement_suggestions.map(&:from_transaction_id)
      @awaiting_settlement = current_user.finance_transactions.live.pending_settlement.where.not(bank_posting_status: "cancelled")
        .where.not(bank_account_id: nil).where.not(id: suggested).includes(:bank_account, :statement).order(:booked_on, :id).limit(50).to_a
    end

    def decide
      return decide_review if params[:settlement_review].present?
      return decide_settlement if params[:settlement_link].present? || params[:settlement_entry].present?
      TransferReview.new(current_user).decide(params[:revision], params[:decision])
      redirect_to finance_reconciliation_path
    rescue Ledger::Invalid => error
      redirect_to finance_reconciliation_path, alert: ledger_errors(error.codes)
    end

    private

    def decide_review
      input = params.require(:settlement_review)
      if input[:bank_row].present?
        source, revision = input[:bank_row].to_s.split(":", 2)
        input = input.merge(source: source, source_revision: revision)
      end
      if input[:decision] == "group"
        parts = input.require(:parts).values.select { |part| part[:amount].present? }
        input = input.merge(parts: parts)
      end
      Settlements::DeviceReview.new(current_user).apply!(input)
      redirect_to finance_reconciliation_path(anchor: "bank-settlements"), notice: t("billie.multi_currency.settlements.saved")
    rescue Settlements::DeviceReview::Stale, Settlements::DeviceReview::Invalid, Settlements::Recorder::Error,
      ActiveRecord::RecordInvalid, ActiveRecord::RecordNotFound, ArgumentError
      redirect_to finance_reconciliation_path(anchor: "bank-settlements"), alert: t("billie.multi_currency.settlements.errors.generic")
    end

    SETTLEMENT_ERRORS = %w[already_settled cancelled duplicate_settlement invalid_amount mixed_settlement not_live not_suggested unsupported_currency zero_amount].freeze

    def decide_settlement
      current_user.with_lock do
        if params[:settlement_link].present?
          link = current_user.finance_transaction_links.find(params[:settlement_link])
          reconciler = Settlements::Reconciler.new(current_user, actor: "user")
          (params[:decision] == "confirm") ? reconciler.confirm!(link) : reconciler.reject!(link)
        else
          entry = current_user.finance_transactions.live.find(params[:settlement_entry])
          case params[:decision]
          when "record"
            text = params[:settled_amount].to_s.strip.delete(",")
            raise Settlements::Recorder::Error, :invalid_amount unless text.match?(/\A\d{1,13}(\.\d{1,4})?\z/)
            amount = BigDecimal(text) * (entry.amount.negative? ? -1 : 1)
            on = Date.iso8601(params[:settled_on].to_s)
            Settlements::Recorder.attach!(transaction: entry, amount: amount, currency: params[:settled_currency].to_s.upcase.presence || entry.bank_account.currency,
              on: on, decided_by: "user", actor: "user")
          when "as_entered"
            Settlements::Recorder.confirm_as_entered!(entry)
          else
            raise Settlements::Recorder::Error, :not_suggested
          end
        end
      end
      redirect_to finance_reconciliation_path(anchor: "bank-settlements"), notice: t("billie.multi_currency.settlements.saved")
    rescue Settlements::Recorder::Error => error
      code = SETTLEMENT_ERRORS.include?(error.code) ? error.code : "generic"
      redirect_to finance_reconciliation_path(anchor: "bank-settlements"), alert: t("billie.multi_currency.settlements.errors.#{code}")
    rescue Date::Error
      redirect_to finance_reconciliation_path(anchor: "bank-settlements"), alert: t("billie.multi_currency.settlements.errors.invalid_date")
    end
  end
end
