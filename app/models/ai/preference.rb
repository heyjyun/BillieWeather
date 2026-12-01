module Ai
  # One person's BillieWeather AI settings. A missing row means the defaults: external AI disabled,
  # no personal limits, answers in the interface language.
  #
  # Legacy columns, kept for compatibility (and the Python migration) but read by no request path:
  # default_connection_id, default_model, task_overrides, fallbacks, automatic_selection and the
  # custom_connections_* switch of the retired website AI Connections (docs/architecture/ai-architecture-v2.md §3).
  # local_only and allow_cloud are retired too; they still block BillieWeather AI until the person
  # allows it again in Privacy & Permissions (Ai::Policy).
  class Preference < ActiveRecord::Base
    self.table_name = "ai_preferences"

    # Settings › Language › AI responses. NULL follows the interface language.
    RESPONSE_LOCALES = %w[en zh-CN zh-TW ja ko es].freeze

    belongs_to :user
    validates :monthly_token_limit, :monthly_spend_limit_micros, numericality: {greater_than_or_equal_to: 0, only_integer: true}, allow_nil: true
    validates :review_cadence, inclusion: {in: Finance::ScheduledReview::CADENCES}, allow_nil: true
    validates :response_locale, inclusion: {in: RESPONSE_LOCALES}, allow_nil: true

    # Always read fresh: preferences may change between requests within one process (no stale has_one cache).
    def self.for(user) = find_by(user_id: user.id) || new(user: user)

    # Whether BillieWeather AI may be used for this person (Settings › Privacy & Permissions).
    def managed_ai_allowed? = user.managed_ai_consented_at.present? && managed_ai_switch_on?

    # The person has not turned BillieWeather AI off (the retired local-only and no-cloud switches count as off).
    # Consent is separate: the global consent above, or a surface's own consent (Ai::Policy, Ask Billie).
    def managed_ai_switch_on? = managed_ai_enabled && allow_cloud && !local_only

    # The language AI answers in: the person's choice, else the interface language.
    def response_language(fallback = I18n.locale) = response_locale.presence || fallback.to_s
  end
end
