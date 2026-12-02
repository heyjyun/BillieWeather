module BillieCommand
  module Handlers
    # tax.ask: a tax question answered from the deterministic estimate (Tax::Assistant#answer_only): the estimate,
    # payments, calculation steps, deadlines, missing information, deductions to consider, readiness. Read-only and
    # without AI; the card links to the Tax page that has the details.
    class TaxAsk < Base
      include TaxSupport

      def run(step)
        answer = tax_assistant(step).answer_only(step.params["question"].to_s)
        page = answer["links"].first&.fetch("page", nil) || "tax_overview"
        items = answer["lines"].first(10).map { |row| {label: row["label"].to_s.first(80), sub: row["value"].to_s.first(80)} }
        items += answer["missing"].first(5).map { |label| {label: label.to_s.first(80), sub: I18n.t("billie.tax.common.unknown")} } if answer["topic"] != "missing" && answer["lines"].empty?
        Outcome.new(card: {type: "list", metric: answer["text"].to_s.first(300), count: items.size, items: items, status: answer["status"],
                           disclaimer: answer["disclaimer"], url: tax_url(:"finance_#{page}")})
      end
    end
  end
end
