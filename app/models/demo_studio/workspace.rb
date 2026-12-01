module DemoStudio
  # One synthetic dataset. Its financial records belong to workspace_user (a synthetic user on
  # DemoStudio::Workspaces::DOMAIN), never to the operator. ground_truth holds the simulated future
  # (after as_of) and is never written to the ledger; evaluation compares the real engines with it.
  class Workspace < ApplicationRecord
    self.table_name = "demo_studio_workspaces"
    STATUSES = %w[pending generating ready failed].freeze

    belongs_to :owner, class_name: "User", foreign_key: :owner_user_id, optional: true
    belongs_to :workspace_user, class_name: "User", optional: true

    validates :name, presence: true, length: {maximum: 60}
    validates :profile_key, inclusion: {in: ->(_) { Profiles.keys + Library.keys }}
    validates :months, numericality: {only_integer: true, in: 1..24}
    validates :base_currency, inclusion: {in: Finance::Profile::CURRENCIES}
    validates :status, inclusion: {in: STATUSES}
    validates :seed, numericality: {only_integer: true, in: 0..(2**62)}
    validate :currencies_known

    # Only rows whose owner is this exact account (id and immutable uid).
    def self.owned_by(user) = where(owner_user_id: user.id, owner_finance_uid: user.finance_owner_uid)

    def ready? = status == "ready"

    # A workspace loaded from the pre-generated synthetic library (DemoStudio::Library) rather than simulated.
    def library? = profile_key.to_s.start_with?(Library::PREFIX)

    def profile = Profiles.fetch(profile_key)

    def profile_label = library? ? Library.all[profile_key]&.name : Profiles::ALL.dig(profile_key, :label)

    def profile_summary = library? ? Library.all[profile_key]&.summary : Profiles::ALL.dig(profile_key, :summary)

    private

    def currencies_known
      list = Array(currencies)
      errors.add(:currencies, :invalid) unless list.all? { |code| Finance::Profile::CURRENCIES.include?(code) } && list.uniq.size == list.size && list.size <= 4
    end
  end
end
