module Finance
  class FxController < BaseController
    def show
      render partial: "finance/fx/position", locals: {position: portfolio, prefs: preferences}
    end

    def update
      Fx::Preferences.new(current_user).update!(params.require(:fx).permit(*Fx::Preferences::FIELDS).to_h.symbolize_keys)
      redirect_to finance_settings_path(anchor: "settings-currency"), status: :see_other
    rescue ActiveRecord::RecordInvalid => error
      redirect_to finance_settings_path(anchor: "settings-currency"), alert: error.record.errors.full_messages.to_sentence
    end

    def refresh
      Fx::Synchronizer.new(store: Fx::Store.new).sync
      redirect_to finance_settings_path(anchor: "settings-currency"), status: :see_other
    end

    def evidence
      entry = current_user.finance_transactions.live.find(params[:transaction_id])
      fields = params.require(:quote).permit(:kind, :rate, :to)
      field = {"confirmed" => :confirmed_fx, "settlement" => :settlement_fx}[fields[:kind]]
      from, to = entry.denominated_currency, fields[:to]
      unless field && [from, to].all? { |code| Fx::Registry::UNITS.key?(code) } && from != to && Fx::Registry.decimal(fields[:rate]).positive?
        return head :unprocessable_entity
      end
      entry.with_lock do
        return head :conflict if entry[field].present?
        entry.update!(field => {from: from, to: to, on: entry.booked_on.iso8601, rate: fields[:rate],
          source: fields[:kind] == "settlement" ? "User-recorded settlement" : "User confirmation"})
      end
      redirect_to edit_finance_entry_path(entry), status: :see_other
    rescue ArgumentError, ActiveRecord::RecordInvalid
      head :unprocessable_entity
    end

    def pocket
      account = current_user.finance_bank_accounts.find(params[:account_id])
      record = Fx::Portfolio::Pocket.new(params.require(:pocket).permit(:currency, :amount, :observed_on))
      record.bank_account = account
      return head :unprocessable_entity unless record.observed_on && record.observed_on <= finance_today && record.save
      redirect_to edit_finance_account_path(account), status: :see_other
    rescue ActiveRecord::RecordNotUnique
      head :conflict
    end

    private

    def preferences = @preferences ||= Fx::Preferences.new(current_user).read

    def portfolio
      Fx::Portfolio.new(user: current_user, on: finance_today).value(to: preferences[:base_currency], show_change: preferences[:fx_show_change])
    end

    # Reading a valuation never initiates statement reconciliation or recurring postings.
    def load_finance_profile
      @profile = current_user.finance_profile || Profile.new(user: current_user)
    end
  end
end
