module Finance
  # One account a Finance::InstitutionConnection's provider reported via discover_accounts (§8.2). Never
  # created directly by a controller -- Finance::InstitutionConnection#replace_connected_accounts! is the
  # only writer, so `user_id` always matches the owning connection's owner by construction.
  #
  # `bank_account` is an optional bridge to this app's existing manual ledger account
  # (Finance::BankAccount); nothing here reconciles balances or transactions into the ledger
  # automatically -- that reconciliation is a later milestone, not part of this workstream.
  class ConnectedAccount < ActiveRecord::Base
    self.table_name = "finance_connected_accounts"

    ACCOUNT_TYPES = %w[checking savings credit_card loan investment cash payment_app other].freeze

    belongs_to :institution_connection, class_name: "Finance::InstitutionConnection", inverse_of: :connected_accounts
    belongs_to :user
    belongs_to :bank_account, class_name: "Finance::BankAccount", optional: true

    validates :external_account_id, presence: true, length: {maximum: 160}
    validates :account_type, inclusion: {in: ACCOUNT_TYPES}, allow_nil: true
    validates :currency, format: {with: /\A[A-Z]{3}\z/}, allow_nil: true
    validate :same_owner_as_connection
    validate :bank_account_same_owner

    def as_json_summary
      {
        id: id, external_account_id: external_account_id, account_type: account_type, currency: currency,
        display_name: display_name, mask: mask, current_balance: current_balance&.to_s, available_balance: available_balance&.to_s,
        last_balance_synced_at: last_balance_synced_at&.iso8601, bank_account_id: bank_account_id
      }
    end

    def record_balance!(current:, available: nil, as_of: Time.current)
      update!(current_balance: current, available_balance: available, last_balance_synced_at: as_of)
    end

    private

    def same_owner_as_connection
      errors.add(:institution_connection, :same_owner) if institution_connection && user_id != institution_connection.user_id
    end

    def bank_account_same_owner
      errors.add(:bank_account, :same_owner) if bank_account && bank_account.user_id != user_id
    end
  end
end
