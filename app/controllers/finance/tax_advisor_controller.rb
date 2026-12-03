module Finance
  # Tax Advisor: honest external directory links (no paid geo/API, no fabricated listings) plus the person's
  # own list of advisors they already work with. No invitations, access grants, or live directory search --
  # see app/services/tax/advisor.rb for why.
  class TaxAdvisorController < BaseController
    include TaxWorkspaceContext

    def show
      @directories = Tax::Advisor::DIRECTORIES
      @contacts = Tax::Advisor.contacts(tax_workspace, tax_subject["id"])
    end

    def create_contact
      rescue_tax_errors do
        tax_update("advisor_contact_added") do |workspace, _|
          Tax::Advisor.add!(workspace, subject_id: tax_subject["id"], name: params[:name], firm: params[:firm],
            contact_method: params[:contact_method], contact_value: params[:contact_value], note: params[:note])
        end
        tax_redirect(finance_tax_advisor_path, notice: t("billie.tax.advisor.contacts.saved"))
      end
    end

    def destroy_contact
      rescue_tax_errors do
        tax_update("advisor_contact_removed") do |workspace, _|
          Tax::Advisor.remove!(workspace, subject_id: tax_subject["id"], id: params[:id])
        end
        tax_redirect(finance_tax_advisor_path, notice: t("billie.tax.advisor.contacts.removed"))
      end
    end
  end
end
