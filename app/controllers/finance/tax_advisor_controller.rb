module Finance
  # Tax Advisor: my advisors, review requests, shared records (scoped packages) and permissions (grants).
  # External invitations and advisor sign-in do not exist yet and are shown as unavailable (Tax::Advisors).
  class TaxAdvisorController < BaseController
    include TaxWorkspaceContext

    def show
      @advisors = Tax::Advisors.active_advisors(tax_workspace)
      @grants = tax_workspace.grants.reverse
      @reviews = tax_workspace.reviews.select { |row| row["subject_id"] == tax_subject["id"] }.reverse
      @audit = Tax::Advisors.audit_trail(tax_workspace).first(100)
    end

    def create_advisor
      rescue_tax_errors do
        tax_update("advisor_added") { |workspace, _| Tax::Advisors.add!(workspace, name: params[:name], email: params[:email], firm: params[:firm], role: params[:role]) }
        tax_redirect(finance_tax_advisor_path, notice: t("billie.tax.advisor.added"))
      end
    end

    def destroy_advisor
      rescue_tax_errors do
        tax_update("advisor_removed") { |workspace, _| Tax::Advisors.remove!(workspace, params[:id]) }
        tax_redirect(finance_tax_advisor_path, notice: t("billie.tax.advisor.removed"))
      end
    end

    def create_grant
      rescue_tax_errors do
        tax_update("access_granted") do |workspace, _|
          Tax::Advisors.grant!(workspace, advisor_id: params[:advisor_id], scopes: params[:scopes], tax_years: params[:tax_years],
            days: params[:days], consent: params[:consent] == "1", subject_id: tax_subject["id"])
        end
        tax_redirect(finance_tax_advisor_path(tab: "permissions"), notice: t("billie.tax.advisor.granted"))
      rescue Tax::Advisors::Refused
        tax_redirect(finance_tax_advisor_path(tab: "permissions"), alert: t("billie.tax.advisor.consent_required"))
      end
    end

    def revoke_grant
      rescue_tax_errors do
        tax_update("access_revoked") { |workspace, _| Tax::Advisors.revoke!(workspace, params[:id]) }
        tax_redirect(finance_tax_advisor_path(tab: "permissions"), notice: t("billie.tax.advisor.revoked"))
      end
    end

    # A package limited to the grant's scopes, for the selected subject and year. Refused once the grant is
    # revoked or expired, or for a year/subject the grant does not cover.
    def export_package
      grant = Tax::Advisors.authorize_export!(tax_workspace, params[:id], subject_id: tax_subject["id"], tax_year: tax_year)
      readiness = Tax::Readiness.checklist(tax_profile, tax_summary, tax_assessment)
      package = Tax::Workpaper.build(tax_profile, tax_summary, tax_assessment, readiness, scopes: grant["scopes"])
      advisor = tax_workspace.find("advisors", grant["advisor_id"])
      package["shared_with"] = advisor&.slice("name", "firm", "role", "verification")
      package["grant"] = grant.slice("id", "scopes", "tax_years", "expires_at")
      tax_update("advisor_package_exported") { |workspace, _| workspace.audit!("advisor_package_exported", {"grant" => grant["id"], "tax_year" => tax_year}) }
      send_data JSON.pretty_generate(package), filename: "billieweather-tax-advisor-package-#{tax_year}.json", type: "application/json", disposition: "attachment"
    rescue Tax::Advisors::Refused => error
      tax_redirect(finance_tax_advisor_path(tab: "shared"), alert: t("billie.tax.advisor.refused.#{error.message}", default: t("billie.tax.advisor.refused.generic")))
    end

    def create_review
      rescue_tax_errors do
        tax_update("review_requested") do |workspace, _|
          Tax::Advisors.request_review!(workspace, advisor_id: params[:advisor_id], subject_id: tax_subject["id"], tax_year: tax_year, topic: params[:topic])
        end
        tax_redirect(finance_tax_advisor_path(tab: "reviews"), notice: t("billie.tax.advisor.review_saved"))
      end
    end

    def update_review
      rescue_tax_errors do
        tax_update("review_updated") { |workspace, _| Tax::Advisors.update_review!(workspace, params[:id], status: params[:status], note: params[:note], author: params[:author].presence || "you") }
        tax_redirect(finance_tax_advisor_path(tab: "reviews"), notice: t("billie.tax.advisor.review_saved"))
      end
    end
  end
end
