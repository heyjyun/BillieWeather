module Finance
  # The model supplies narrative only. Layout and references are composed from the actual
  # result of a permitted tool. References are local to this response.
  module BillieResponse
    VERSION = "billie-response/1"

    def self.layout(monthly_summary: nil)
      blocks = [{type: "markdown", ref: "answer"}]
      if monthly_summary.is_a?(Hash) && Array(monthly_summary[:monthly]).any?
        blocks << {type: "monthly_comparison", ref: "monthly_summary",
          labels: %w[month income expenses].map { |id| I18n.t("billie.export.workbook.columns.#{id}") }}
      end
      {version: VERSION, blocks: blocks}
    end
  end
end
