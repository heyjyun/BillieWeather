module Finance
  # Tax Advisor: coming soon. A placeholder page only — no advisor onboarding, invitations, sharing or payments exist yet
  # (docs/architecture/tax-department.md, "Coming soon"). The module stays available so it can be shown or hidden in the
  # Feature Library like the other Tax modules.
  class TaxAdvisorController < BaseController
    include TaxWorkspaceContext

    def show
      render "finance/tax/coming_soon", locals: {feature: "advisor"}
    end
  end
end
