module Finance
  # Currency Display (single | multi) chosen by one viewer for one account. Presentation only: it never
  # enables, restricts or changes the account's currency subledgers or any financial record.
  class AccountDisplayPreference < ActiveRecord::Base
    self.table_name = "finance_account_display_preferences"
    MODES = %w[single multi].freeze
    DEFAULT = "single"

    belongs_to :user
    belongs_to :bank_account, class_name: "Finance::BankAccount"

    validates :currency_display_mode, inclusion: {in: MODES}
    validates :bank_account_id, uniqueness: {scope: :user_id}

    # {account_id => mode} for a viewer; accounts without a row use DEFAULT.
    def self.modes_for(user, account_ids)
      where(user_id: user.id, bank_account_id: account_ids).pluck(:bank_account_id, :currency_display_mode).to_h
        .then { |found| account_ids.to_h { |id| [id, found.fetch(id, DEFAULT)] } }
    end

    def self.set!(user:, account:, mode:)
      raise ArgumentError, "invalid_mode" unless MODES.include?(mode.to_s)
      raise ActiveRecord::RecordNotFound unless account.user_id == user.id # shared Business access widens this check
      row = find_or_initialize_by(user_id: user.id, bank_account_id: account.id)
      row.update!(currency_display_mode: mode.to_s)
      row
    end
  end
end
