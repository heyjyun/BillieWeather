module BillieCommand
  # One person's NLP preference (System 1 personalization, Phase 6.5 / 7.7). Strictly per person.
  #   kind: account_alias (key: alias → value: account id) · category_alias (key: word → value: category name)
  #         merchant_category (key: merchant → value: category name) · default_account (key: "expense"|"income")
  #         default_currency (key: "default")
  #   status: confirmed (the person chose or confirmed it; trusted) · suggested (inferred; only ever offered)
  class Preference < ActiveRecord::Base
    self.table_name = "billie_command_preferences"

    KINDS = %w[account_alias category_alias merchant_category default_account default_currency].freeze
    STATUSES = %w[confirmed suggested].freeze
    PROVENANCES = %w[explicit correction confirmation inferred].freeze

    belongs_to :user

    validates :kind, inclusion: {in: KINDS}
    validates :status, inclusion: {in: STATUSES}
    validates :provenance, inclusion: {in: PROVENANCES}
    validates :key, :value, presence: true, length: {maximum: 80}

    scope :confirmed, -> { where(status: "confirmed") }

    def self.normalize_key(text) = text.to_s.unicode_normalize(:nfkc).downcase.gsub(/\s+/, " ").strip.first(80)
  end
end
