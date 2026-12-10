module Ai
  # The owner's server-side AI access policy. Today it has one setting, a temporary open-access window:
  #
  #   BILLIE_AI_OPEN_ACCESS_UNTIL=2026-12-02T10:00:00Z   (ISO 8601, on the Rails deployment)
  #
  # Until that time every registered person may use BillieWeather AI without plan allowances, plan model lists,
  # personal monthly limits or a price requirement, and ordinary Settings show no AI usage-limit fields.
  # Unchanged inside the window: privacy and Ask Billie financial-data permissions, the BillieWeather AI on/off
  # switch, Explore Demo exclusion, sensitive-content refusals, the per-person abuse rate limit on the ask
  # endpoints, the operator's layer budgets (BILLIE_<ENV>_BAIE_<TIER>_*) and full usage metering.
  #
  # At the time given (or with the variable unset or unparseable) the normal plan and personal-limit policy
  # applies again on the next request; nothing needs to be redeployed. Not a pricing or subscription policy.
  #
  # The window is time-boxed by construction (PWA-183): a deadline more than MAX_WINDOW after the moment of the
  # check is refused as if the variable were unset, so a mistyped year or a forgotten "until 2099" can never
  # turn the plan and personal-limit gates off for good. A longer window means setting the variable again.
  module AccessPolicy
    OPEN_UNTIL = "BILLIE_AI_OPEN_ACCESS_UNTIL"
    MAX_WINDOW = 14.days

    module_function

    def open_until
      raw = ENV[OPEN_UNTIL].to_s.strip
      return if raw.empty?
      Time.iso8601(raw)
    rescue ArgumentError
      nil
    end

    def open?(now = Time.current)
      deadline = open_until
      deadline.present? && now < deadline && deadline <= now + MAX_WINDOW
    end
  end
end
