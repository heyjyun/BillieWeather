module Finance
  module Receivables
    # Recommended collection actions: deterministic suggestions only. BillieWeather never sends a
    # reminder, contacts a customer, or changes an invoice on its own; every action needs the person
    # to do it (or to confirm it on the invoice page, e.g. a write-off).
    module Actions
      KEYS = %w[reminder_before_due send_reminder call_customer offer_payment_plan final_notice review_write_off follow_up_hold confirm_payment_schedule].freeze

      module_function

      def for(classification:, days_overdue:, score: nil)
        keys = case classification
        when "temporary_non_collection" then %w[follow_up_hold]
        when "current" then %w[reminder_before_due]
        when "overdue"
          case days_overdue
          when 1..30 then %w[send_reminder]
          when 31..60 then %w[call_customer]
          when 61..90 then %w[offer_payment_plan]
          else %w[final_notice review_write_off]
          end
        else []
        end
        keys = ["confirm_payment_schedule"] + keys if classification == "overdue" && score&.contributions&.any? { |item| item[:factor] == "partial_payment" }
        keys.map { |key| {action: key, requires_confirmation: true, automated: false} }
      end
    end
  end
end
