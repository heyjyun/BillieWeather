module Finance
  # Tax Filing: coming soon. A placeholder page only — no return submission, e-filing or payments exist yet
  # (docs/architecture/tax-department.md, "Coming soon"). The module stays available so it can be shown or hidden in the
  # Feature Library like the other Tax modules.
  class TaxFilingController < BaseController
    include TaxWorkspaceContext

    def show
      render "finance/tax/coming_soon", locals: {feature: "filing"}
    end
  end
end
