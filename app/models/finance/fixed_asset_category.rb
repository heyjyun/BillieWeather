module Finance
  # A category or subcategory the person adds under one of the five built-in asset categories
  # (for example Real Estate › Rental apartments › Downtown). Two levels: a category and its subcategories.
  class FixedAssetCategory < ActiveRecord::Base
    self.table_name = "finance_fixed_asset_categories"

    belongs_to :user
    belongs_to :parent, class_name: "Finance::FixedAssetCategory", optional: true
    has_many :children, class_name: "Finance::FixedAssetCategory", foreign_key: :parent_id, dependent: :delete_all

    validates :name, presence: true, length: {maximum: 60}, format: {with: /\A[^\p{Cc}]*\z/}
    validates :base_category, inclusion: {in: FixedAsset::CATEGORIES}
    validates :name, uniqueness: {scope: [:user_id, :parent_id], case_sensitive: false}
    validate do
      if parent
        errors.add(:parent, :invalid) if parent.user_id != user_id || parent.parent_id.present? || parent.base_category != base_category
      end
    end

    before_validation { self.name = name.to_s.squish }

    def path_name
      base = I18n.t("billie.fixed_assets.categories.#{base_category}")
      [base, parent&.name, name].compact.join(" › ")
    end
  end
end
