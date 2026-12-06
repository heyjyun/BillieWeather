module Feedback
  # Localized strings the Web widget and the apps render, so both show the same wording from one source
  # (config/locales/billie_feedback.*.yml). Reward wording is included only for an eligible Founding Member:
  # ordinary people never receive "Earn" or credit text.
  module Copy
    SECTIONS = %i[entry consent failure_types statuses history diagnostics_labels].freeze

    module_function

    def for(rewards:)
      base = SECTIONS.to_h { |section| [section, I18n.t("billie.feedback.#{section}")] }
      base[:entry] = base[:entry].merge(retention: I18n.t("billie.feedback.entry.retention", days: Retention.days))
      rewards ? base.merge(rewards: I18n.t("billie.feedback.rewards"), reward_statuses: I18n.t("billie.feedback.reward_statuses")) : base
    end
  end
end
