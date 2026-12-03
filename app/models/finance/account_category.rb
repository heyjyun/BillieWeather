module Finance
  # A person's organizational classification for accounts (spec §8/§9) — NEVER the source of financial
  # nature: account_type/account_subtype alone decide accounting treatment (Finance::Domain,
  # untouched by this file). Two levels, mirrors Finance::FixedAssetCategory's shape. built_in_key marks
  # a row seeded from the default template so "restore defaults" can recreate a missing one without
  # touching anything the person renamed or created themselves (renaming clears built_in_key).
  class AccountCategory < ActiveRecord::Base
    self.table_name = "finance_account_categories"

    BUILT_IN_KEYS = %w[liquid financial crypto liabilities other].freeze

    belongs_to :user
    belongs_to :parent, class_name: "Finance::AccountCategory", optional: true
    has_many :children, class_name: "Finance::AccountCategory", foreign_key: :parent_id, inverse_of: :parent, dependent: :nullify
    has_many :bank_accounts, class_name: "Finance::BankAccount", foreign_key: :account_category_id, inverse_of: :account_category, dependent: :nullify

    validates :name, presence: true, length: {maximum: 60}, format: {with: /\A[^\p{Cc}]*\z/}
    validates :name, uniqueness: {scope: [:user_id, :parent_id], case_sensitive: false}
    validates :built_in_key, inclusion: {in: BUILT_IN_KEYS}, allow_nil: true
    validate do
      errors.add(:parent, :invalid) if parent && (parent.user_id != user_id || parent.parent_id.present?)
      errors.add(:built_in_key, :invalid) if built_in_key && parent_id.present?
    end

    before_validation { self.name = name.to_s.squish }

    scope :visible, -> { where(hidden: false) }
    scope :top_level, -> { where(parent_id: nil) }
    scope :ordered, -> { order(:sort_order, :id) }

    # The label people see: a built-in's localized template label, or the person's own name.
    def display_name(locale: I18n.locale)
      built_in_key ? I18n.t("billie.accounts_redesign.categories.built_in.#{built_in_key}", locale: locale) : name
    end

    def path_name(locale: I18n.locale)
      [parent&.display_name(locale: locale), display_name(locale: locale)].compact.join(" › ")
    end

    # Renaming detaches a built-in from the template: restore_defaults! will then reseed the original
    # under a fresh row instead of overwriting what the person renamed (spec §9).
    def rename!(new_name)
      update!(name: new_name.to_s.squish, built_in_key: nil)
    end

    def move_to!(new_parent)
      raise ArgumentError, "account categories are two levels only" if new_parent && (new_parent.id == id || new_parent.parent_id.present? || children.exists?)
      update!(parent: new_parent, built_in_key: new_parent ? nil : built_in_key)
    end

    # Combine this category into `other`: every account and subcategory moves, then this row is gone.
    def merge_into!(other)
      raise ArgumentError, "cannot merge across users" unless other.user_id == user_id
      return if other.id == id
      transaction do
        children.update_all(parent_id: other.id)
        bank_accounts.update_all(account_category_id: other.id)
        destroy!
      end
    end

    # Safe delete (spec §9): accounts and subcategories are reassigned, never destroyed. Accounts fall
    # back to auto-assignment on their next save rather than being left uncategorized.
    def remove!
      transaction do
        children.update_all(parent_id: nil)
        bank_accounts.update_all(account_category_id: nil, category_auto_assigned: true)
        destroy!
      end
    end

    # Create-or-reuse by name (case-insensitive, top-level), so typing an existing category's name
    # again never creates a duplicate (spec §9.1 inline "create a category inline when appropriate").
    def self.find_or_create_for(user:, name:)
      clean = name.to_s.squish
      return nil if clean.blank?
      top_level.find_by(user_id: user.id, name: clean) ||
        top_level.where(user_id: user.id).where("lower(name) = ?", clean.downcase).first ||
        create!(user_id: user.id, name: clean)
    end

    # Recreates any missing built-in top-level category without touching what the person already has
    # (renamed or deleted built-ins stay gone/renamed; only a genuinely missing key is recreated).
    def self.restore_defaults!(user)
      BUILT_IN_KEYS.each_with_index do |key, index|
        next if exists?(user_id: user.id, built_in_key: key)
        create!(user_id: user.id, built_in_key: key, name: key.titleize, sort_order: index)
      end
    end
  end
end
