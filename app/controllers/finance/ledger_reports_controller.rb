module Finance
  # Reports (报表) by kind: spending by category (refunds netted), income by category, by account,
  # merchant, project and tag, a monthly trend and net worth, for any period.
  #
  # Reports 2.0: while Finance::Reports::Studio.enabled?, the page also carries the Reports Studio host
  # (@studio_payload, see show.html.erb) and keeps this server-rendered report as its no-JS fallback.
  # While the flag is off the page is rendered exactly as before.
  class LedgerReportsController < BaseController
    before_action :load_studio_payload, only: :show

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

    def load_studio_payload
      return unless Finance::Reports::Studio.enabled?

      routes = Rails.application.routes.url_helpers
      item = ->(name) { routes.public_send(name, uuid: "__UUID__") }
      @studio_payload = {
        endpoints: {
          facts: routes.finance_reports_studio_facts_path, preferences: routes.finance_reports_studio_preferences_path,
          saved: routes.finance_reports_studio_saved_path, savedItem: item.call(:finance_reports_studio_saved_item_path),
          snapshots: routes.finance_reports_studio_snapshots_path, snapshot: item.call(:finance_reports_studio_snapshot_path),
          exports: routes.finance_reports_studio_exports_path, resolve: routes.finance_reports_ai_resolve_path,
          commentary: routes.finance_reports_ai_commentary_path, signals: routes.finance_reports_ai_signals_path,
          fontBase: "/reports-studio/fonts/", classic: finance_ledger_report_path
        },
        locale: I18n.locale.to_s, today: finance_today.iso8601, currency: @profile&.currency || "USD",
        features: studio_features, ai: defined?(Finance::ReportsAiController) ? true : false
      }
    end

    # What the workspace has, for Report Library availability (registry templates' `requires`).
    def studio_features
      uid = current_user.id
      features = []
      if BankAccount.where(user_id: uid).exists?
        features.push("accounts", "balances")
      end
      features << "budgets" if Budget.where(user_id: uid).exists?
      features << "recurring" if RecurringRule.where(user_id: uid).exists?
      features << "projects" if Project.where(user_id: uid, archived_at: nil).exists?
      features << "business_accounting" if Book.where(user_id: uid, book_type: "business", archived_at: nil).exists?
      features << "fixed_assets" if module_enabled?("fixed_assets") && FixedAsset.where(user_id: uid).exists?
      features << "tax" if ::Tax::WorkspaceRecord.where(user_id: uid).exists?
      features
    end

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
