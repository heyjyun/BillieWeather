module Finance
  # Receivables Risk Analysis (docs/architecture/receivables-risk.md).
  #
  # Feature flag: on in development and test; in production only when BILLIE_FEATURE_RECEIVABLES=1.
  # While off, the Receivables Risk and Scenario Analysis tabs are not shown, their web routes and the
  # client API answer 404, and the Cash-flow Forecast page renders exactly as before.
  module Receivables
    FLAG = "BILLIE_FEATURE_RECEIVABLES"

    module_function

    def enabled?
      Rails.env.local? || ENV[FLAG] == "1"
    end

    # The date payments recorded by `as_of` first covered the invoice amount, or nil.
    def settled_on(invoice, as_of)
      total = BigDecimal(0)
      invoice.payments.each do |payment|
        next if payment.received_on > as_of
        total += payment.amount.to_d
        return payment.received_on if total >= invoice.amount.to_d
      end
      nil
    end
  end
end
