module Finance
  # A personal institution a person typed instead of picking a global one (spec §5.3). Shared reference
  # data (InstitutionDomain) is never mutated by this; a personal institution never becomes global on its
  # own, and stays isolated to the user who created it.
  class UserInstitution < ActiveRecord::Base
    self.table_name = "finance_user_institutions"

    belongs_to :user
    has_many :bank_accounts, class_name: "Finance::BankAccount", foreign_key: :user_institution_id, inverse_of: :user_institution, dependent: :nullify

    validates :name, presence: true, length: {maximum: 100}, format: {with: /\A[^\p{Cc}]*\z/}
    validates :name, uniqueness: {scope: :user_id, case_sensitive: false}
    validates :institution_type, inclusion: {in: InstitutionDomain::TYPES}, allow_nil: true
    validates :country, format: {with: /\A[A-Z]{2}\z/}, allow_nil: true

    before_validation { self.name = name.to_s.squish }

    # Create-or-reuse by name (case-insensitive), so typing the same custom institution twice never
    # creates two rows (spec §4: "create or reuse a user-specific custom institution").
    def self.find_or_create_for(user:, name:, institution_type: nil, country: nil)
      clean = name.to_s.squish
      return nil if clean.blank?
      existing = where(user_id: user.id).where("lower(name) = ?", clean.downcase).first
      return existing if existing
      create!(user_id: user.id, name: clean, institution_type: institution_type, country: country)
    end

    # Merge this institution's accounts into `other` and delete this row (spec §18 "merge duplicate
    # personal institutions safely"). Never touches transactions or balances.
    def merge_into!(other)
      raise ArgumentError, "cannot merge across users" unless other.user_id == user_id
      return if other.id == id
      transaction do
        bank_accounts.update_all(user_institution_id: other.id)
        destroy!
      end
    end
  end
end
