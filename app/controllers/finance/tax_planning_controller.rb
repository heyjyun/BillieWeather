module Finance
  # Tax Planning: annual forecast, reserves and estimated payments, opportunities, and scenarios.
  class TaxPlanningController < BaseController
    include TaxWorkspaceContext

    def show
      @opportunities = Tax::Planning.opportunities(tax_profile, tax_summary, tax_assessment)
      @scenarios = tax_workspace.scenarios.select { |row| row["subject_id"] == tax_subject["id"] && row["tax_year"].to_i == tax_year }
        .map { |row| Tax::Planning.compare(tax_profile, tax_summary, row, today: finance_today) }
    end

    def create_scenario
      rescue_tax_errors do
        type = params[:type].to_s
        amount = Tax::Money.parse(params[:amount])
        raise ArgumentError unless Tax::Planning::SCENARIO_TYPES.key?(type) && amount&.positive?
        tax_update("scenario_added") do |workspace, _|
          raise ArgumentError if workspace.scenarios.length >= 30
          workspace.scenarios << {"id" => Tax::Workspace.new_id, "subject_id" => tax_subject["id"], "tax_year" => tax_year, "type" => type,
                                  "amount" => Tax::Money.to_s(amount), "name" => params[:name].to_s.strip.first(80).presence, "created_at" => Time.current.utc.iso8601}.compact
          workspace.audit!("scenario_added", {"type" => type})
        end
        tax_redirect(finance_tax_planning_path(tab: "scenarios"), notice: t("billie.tax.scenarios.saved"))
      end
    end

    def destroy_scenario
      rescue_tax_errors do
        tax_update("scenario_removed") do |workspace, _|
          workspace.scenarios.reject! { |row| row["id"] == params[:id] } or raise ActiveRecord::RecordNotFound
        end
        tax_redirect(finance_tax_planning_path(tab: "scenarios"), notice: t("billie.tax.scenarios.removed"))
      end
    end
  end
end
