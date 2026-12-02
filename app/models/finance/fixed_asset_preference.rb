module Finance
  # Display Options for Fixed Assets (one row per person; per-asset overrides are FixedAsset#display_overrides).
  # Presentation only: it never changes a figure, a calculation or a record, and it never hides a material risk
  # (negative equity is always shown). `revision` increases on every change so clients can synchronise.
  class FixedAssetPreference < ActiveRecord::Base
    self.table_name = "finance_fixed_asset_preferences"

    belongs_to :user

    validates :user_id, uniqueness: true
    validate { errors.add(:columns, :invalid) unless columns.is_a?(Array) && (columns - FixedAssets::DisplayOptions::METRICS).empty? }

    before_validation { self.columns = Array(columns).map(&:to_s).uniq & FixedAssets::DisplayOptions::METRICS }
    before_save { self.revision = revision.to_i + 1 if changed? }

    def self.for(user) = find_by(user_id: user.id)
  end
end
