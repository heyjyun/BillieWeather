module BillieCredits
  # Contract for future credit purchases (owner decision D02: real-money purchase and charging are NOT
  # approved). A payment provider adapter would call fulfill! after a confirmed, settled payment, with the
  # provider's payment id as the idempotency key; the grant source is "purchased". Today every call is
  # refused and the ledger policy cannot make purchased credits issuable (PolicyStore validation).
  module Purchases
    module_function

    def enabled? = Policy.purchases_enabled?

    def quote(*) = raise(Errors::Disabled, "credit purchases are not available")

    def fulfill!(user:, provider:, payment_ref:, units:)
      raise Errors::Disabled, "credit purchases are not available" unless enabled?
      Accounting.create_grant!(user: user, source: "purchased", units: units, idempotency_key: "purchase:#{provider}:#{payment_ref}",
        provenance_type: "payment", provenance_ref: "#{provider}:#{payment_ref}")
    end
  end
end
