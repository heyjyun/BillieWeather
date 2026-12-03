module Finance
  # The model supplies narrative only. Layout and references are composed from the actual
  # result of a permitted tool. References are local to this response.
  module BillieResponse
    VERSION = "billie-response/1"

    def self.monthly_artifact(summary)
      return unless summary.is_a?(Hash)
      currency = summary[:currency] || summary["currency"]
      rows = summary[:monthly] || summary["monthly"]
      return unless currency.is_a?(String) && currency.match?(/\A[A-Z]{3}\z/) && rows.is_a?(Array) && rows.size.between?(1, 12)
      monthly = rows.map do |row|
        return unless row.is_a?(Hash)
        fields = row.stringify_keys.slice("month", "income", "expenses")
        month = fields["month"]
        return unless month.is_a?(String) && month.match?(/\A\d{4}-(?:0[1-9]|1[0-2])(?:-01)?\z/)
        return unless fields.values_at("income", "expenses").all? { |v| v.is_a?(String) && v.match?(/\A-?\d{1,18}(?:\.\d{1,6})?\z/) }
        fields
      end
      {"version" => VERSION, "monthly_summary" => {"currency" => currency, "monthly" => monthly}}
    end

    def self.layout(monthly_summary: nil)
      blocks = [{type: "markdown", ref: "answer"}]
      rows = monthly_summary[:monthly] || monthly_summary["monthly"] if monthly_summary.is_a?(Hash)
      if rows.is_a?(Array) && rows.size.between?(1, 12)
        blocks << {type: "monthly_comparison", ref: "monthly_summary",
          labels: %w[month income expenses].map { |id| I18n.t("billie.export.workbook.columns.#{id}") }}
      end
      {version: VERSION, blocks: blocks}
    end
  end
end
