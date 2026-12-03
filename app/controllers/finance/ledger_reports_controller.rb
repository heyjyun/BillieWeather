module Finance
  # Reports (报表) by kind: spending by category (refunds netted), income by category, by account,
  # merchant, project and tag, a monthly trend and net worth, for any period.
  class LedgerReportsController < BaseController
    def show
      @period = DashboardPeriod.new(preset: params[:preset].presence || "this_month", start_date: params[:start_date], end_date: params[:end_date], today: finance_today)
      @dimension = params[:dimension].presence_in(LedgerReport::DIMENSIONS) || "category"
      @report = LedgerReport.new(user: current_user, start_date: @period.start_date, end_date: @period.end_date)
      @node = (@dimension == "category" && params[:node].present? && @report.tree.node(params[:node])) ? @report.tree.node(params[:node]).name : nil
      @rows = @report.by(@dimension, node: @node)
      # Twelve whole calendar months ending with the period's month (not end_date << 11, which cut the oldest month to a day or two).
      monthly_end = @period.end_date || finance_today
      monthly_report = LedgerReport.new(user: current_user, start_date: monthly_end.beginning_of_month << 11, end_date: monthly_end)
      @monthly = monthly_report.monthly
      @monthly_missing = monthly_report.valuation.missing_ids.size
      load_accounting_report
    rescue DashboardPeriod::InvalidPeriod => error
      @period = DashboardPeriod.new(preset: "this_month", today: finance_today)
      flash.now[:alert] = error.message
      retry_render
    end

    private

    def load_accounting_report
      book = Book.find_by(user_id: current_user.id, default_book: true, book_type: "business", archived_at: nil)
      return unless book

      as_of = @period.end_date || finance_today
      @pending_rate_count = PendingAccountingPost.where(book: book, rate_on: ..as_of).count
      @trial_balance = Accounting::Reports.trial_balance(book, as_of: as_of)
      return if params[:ledger_account_id].blank?

      account = LedgerAccount.find_by(id: params[:ledger_account_id], book_id: book.id, user_id: current_user.id)
      return unless account

      from = @period.start_date || JournalEntry.where(book_id: book.id, user_id: current_user.id)
        .where(recognition_date: ..as_of).minimum(:recognition_date) || as_of
      @general_ledger = Accounting::Reports.general_ledger(book, account, from: from, to: as_of)
    end

    def retry_render
      @dimension = "category"
      @report = LedgerReport.new(user: current_user, start_date: @period.start_date, end_date: @period.end_date)
      @rows = @report.by(@dimension)
      @monthly = @report.monthly
      render :show, status: :unprocessable_entity
    end
  end
end
