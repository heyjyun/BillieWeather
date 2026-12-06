module Finance
  # Shared by the six Tax pages (docs/architecture/tax-department.md): the person's Tax workspace, the selected
  # tax subject and tax year, and saving changes as a new workspace revision. Selecting a year or subject
  # never writes data (kept in the session); only real changes create revisions.
  module TaxWorkspaceContext
    extend ActiveSupport::Concern

    TABS = {
      "tax_overview" => %w[overview obligations payments],
      "tax_profile" => %w[profile income business history],
      "tax_planning" => %w[forecast opportunities scenarios],
      "tax_preparation" => %w[income_expenses deductions documents review],
      # Tax Filing and Tax Advisor are each a single linear page (no tabs).
      "tax_filing" => [],
      "tax_advisor" => []
    }.freeze

    included do
      helper_method :tax_workspace, :tax_profile, :tax_year, :tax_subject, :tax_tab, :tax_tabs, :tax_years,
        :tax_assessment, :tax_summary, :tax_assistant
      before_action :select_tax_context
    end

    private

    def tax_store = @tax_store ||= Tax::WorkspaceStore.new(current_user)

    def tax_workspace = @tax_workspace ||= tax_store.load

    def tax_year = @tax_year

    def tax_subject = tax_workspace.subject(@tax_subject_id) || tax_workspace.active_subject

    def tax_profile = @tax_profile ||= Tax::Profile.new(tax_workspace, subject_id: tax_subject["id"], tax_year: tax_year)

    def tax_years
      current = finance_today.year
      ((current - 4)..(current + 1)).to_a.reverse
    end

    def tax_tabs = TABS.fetch(current_module_id)

    def tax_tab
      requested = params[:tab].to_s
      tax_tabs.include?(requested) ? requested : tax_tabs.first
    end

    def tax_currency = tax_profile.currency

    def tax_summary
      @tax_summary ||= Tax::Ledger.new(current_user, tax_workspace, subject_id: tax_subject["id"], tax_year: tax_year, currency: tax_currency).summary
    end

    def tax_assessment = @tax_assessment ||= Tax::Assessment.new(tax_profile, summary: tax_summary, today: finance_today).call

    # Billie in Tax for the selected subject and year (answers, editable proposals, confirmation).
    def tax_assistant = @tax_assistant ||= Tax::Assistant.new(user: current_user, store: tax_store, subject_id: tax_subject["id"], tax_year: tax_year, today: finance_today)

    def select_tax_context
      year = Integer(params[:year].to_s, exception: false)
      session[:tax_year] = year if year && tax_years.include?(year)
      @tax_year = tax_years.include?(session[:tax_year].to_i) ? session[:tax_year].to_i : finance_today.year
      subject = params[:subject].to_s
      session[:tax_subject] = subject if subject.present? && tax_workspace.subject(subject)
      @tax_subject_id = session[:tax_subject]
    end

    # Saves a change as a new revision. The block receives the current workspace (re-read under a lock) and a
    # profile for the selected subject/year; it returns a value that is passed back.
    def tax_update(action)
      subject_id = tax_subject["id"]
      result = tax_store.update(action: action, expected_revision: params[:revision].presence) do |workspace|
        yield workspace, Tax::Profile.new(workspace, subject_id: subject_id, tax_year: tax_year)
      end
      @tax_workspace = @tax_profile = @tax_summary = @tax_assessment = @tax_assistant = nil
      result
    end

    def tax_redirect(path, notice: nil, alert: nil)
      respond_to do |format|
        format.json {
          render json: {ok: alert.nil?, notice: notice, alert: alert, error: (alert == t("billie.tax.errors.conflict")) ? "conflict" : nil}.compact, status: if alert == t("billie.tax.errors.conflict")
                                                                                                                                                               :conflict
                                                                                                                                                             else
                                                                                                                                                               (alert ? :unprocessable_entity : :ok)
                                                                                                                                                             end
        }
        format.any { redirect_to path, notice: notice, alert: alert }
      end
    end

    def rescue_tax_errors
      yield
    rescue Tax::WorkspaceStore::Conflict
      tax_redirect(url_from(request.referer) || finance_tax_overview_path, alert: t("billie.tax.errors.conflict"))
    rescue Tax::Profile::InvalidValue, ArgumentError
      tax_redirect(url_from(request.referer) || finance_tax_overview_path, alert: t("billie.tax.errors.invalid"))
    rescue Tax::Profile::ConfirmationRequired
      tax_redirect(url_from(request.referer) || finance_tax_overview_path, alert: t("billie.tax.errors.confirmation_required"))
    rescue ActiveRecord::RecordNotFound
      respond_to do |format|
        format.json { render json: {error: "not_found"}, status: :not_found }
        format.any { raise }
      end
    end
  end
end
