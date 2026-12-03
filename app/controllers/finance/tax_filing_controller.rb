module Finance
  # Tax Filing: the readiness -> review -> documents -> export -> method -> outcome journey
  # (docs/architecture/tax-department.md). Reuses Tax::Readiness and Tax::Workpaper/export built for Tax
  # Preparation; the only new entity is the person's own filing record (Tax::Filing). BillieWeather never
  # files, pays or transmits a return -- native e-filing stays gated (docs/research/tax-official-rules.md).
  class TaxFilingController < BaseController
    include TaxWorkspaceContext

    def show
      @readiness = Tax::Readiness.checklist(tax_profile, tax_summary, tax_assessment)
      @documents = Tax::Readiness.expected_documents(tax_profile)
      @filing = Tax::Filing.current(tax_workspace, tax_subject["id"], tax_year)
      @step = Tax::Filing.step(@readiness, @filing)
    end

    def record
      rescue_tax_errors do
        tax_update("filing_recorded") do |workspace, _|
          Tax::Filing.record!(workspace, subject_id: tax_subject["id"], tax_year: tax_year, method: params[:method],
            status: params[:status], filed_on: params[:filed_on], confirmation_number: params[:confirmation_number],
            final_liability: params[:final_liability], actual_payments: params[:actual_payments],
            refund_amount: params[:refund_amount], note: params[:note])
        end
        tax_redirect(finance_tax_filing_path, notice: t("billie.tax.filing.saved"))
      end
    end
  end
end
