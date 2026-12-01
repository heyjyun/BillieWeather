module DemoStudio
  # Proof that the Demo Data Studio account controls its address, bound to its immutable finance_owner_uid.
  # Created only by DemoStudio::VerificationsController after a signed link sent to that address is confirmed
  # by the same signed-in account. See DemoStudio::Access.
  class Operator < ApplicationRecord
    self.table_name = "demo_studio_operators"

    belongs_to :user
    attr_readonly :user_id, :finance_owner_uid

    validates :finance_owner_uid, :verified_email, :verified_at, presence: true
  end
end
