module BillieCommand
  # A sanitized learning sample (Learning::Sanitizer output): a template such as
  # "[relative_date] 在 [merchant] 花了 [amount] [currency]" plus its validated label.
  #   scope personal  belongs to one person (their corrections/confirmations); never shared
  #   scope global    no person link; only synthetic, developer-authored or human-reviewed examples
  class Sample < ActiveRecord::Base
    self.table_name = "billie_command_samples"

    SCOPES = %w[personal global].freeze
    SOURCES = %w[confirmed correction system2_candidate human_reviewed synthetic deterministic].freeze

    belongs_to :user, optional: true

    validates :scope, inclusion: {in: SCOPES}
    validates :source, inclusion: {in: SOURCES}
    validates :intent, :template, :template_digest, presence: true
    validate { errors.add(:source, :invalid) if scope == "global" && !Learning::Policy.global?(source) }
    validate { errors.add(:user, :present) if scope == "global" && user_id }
    validate { errors.add(:user, :blank) if scope == "personal" && user_id.nil? }
  end
end
