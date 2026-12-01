module Finance
  # A customer who owes the person money (accounts receivable). Owner-scoped like every finance
  # record; a name is unique per owner, case-insensitively.
  class ReceivableCustomer < ActiveRecord::Base
    self.table_name = "finance_receivable_customers"

    belongs_to :user
    has_many :invoices, class_name: "Finance::ReceivableInvoice", foreign_key: :customer_id, inverse_of: :customer

    before_validation { self.name = name.to_s.squish }
    validates :name, presence: true, length: {maximum: 120}, format: {with: /\A[^\p{Cc}]*\z/}
    validate :name_unique_for_owner

    scope :for_user, ->(user) { where(user_id: user.id) }
    scope :ordered, -> { order(Arel.sql("lower(name)")) }

    # Finds the owner's customer by name (case-insensitive) or creates it.
    def self.named!(user, name)
      clean = name.to_s.squish
      for_user(user).where("lower(name) = ?", clean.downcase).first || create!(user: user, name: clean)
    rescue ActiveRecord::RecordNotUnique
      for_user(user).where("lower(name) = ?", clean.downcase).first!
    end

    private

    def name_unique_for_owner
      return if name.blank?
      clash = self.class.where(user_id: user_id).where("lower(name) = ?", name.downcase)
      clash = clash.where.not(id: id) if persisted?
      errors.add(:name, :taken) if clash.exists?
    end
  end
end
