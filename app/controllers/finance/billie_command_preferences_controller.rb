module Finance
  # The person's own command shortcuts (BillieCommand::Preference): account aliases ("小蓝卡" → an account),
  # category words ("午饭" → a category), merchant categories and default accounts. Only this person's rows are
  # ever read or written. Suggestions (inferred from what the person did) are listed separately and only become
  # trusted after the person confirms them here; anything can be deleted, or everything reset.
  class BillieCommandPreferencesController < ApplicationController
    layout "billie"
    before_action :authenticate_user!
    before_action { response.headers["Cache-Control"] = "no-store, private" }

    def index
      @preferences = scope.order(:status, :kind, :key).to_a
      @accounts = current_user.finance_bank_accounts.ordered.reject(&:archived?)
      @categories = Finance::Category.names_for(current_user)
      @labels = @accounts.to_h { |a| [a.id.to_s, a.display_name] }
    end

    def create
      kind = params.require(:preference)[:kind].to_s
      key = BillieCommand::Preference.normalize_key(params[:preference][:key])
      value = params[:preference][:value].to_s
      return back(alert: t("billie_command_preferences.invalid")) unless valid?(kind, key, value)
      record = scope.find_or_initialize_by(kind: kind, key: key)
      record.update!(value: value, status: "confirmed", provenance: "explicit")
      back(notice: t("billie_command_preferences.saved"))
    end

    def confirm
      record = scope.find(params[:id])
      return back(alert: t("billie_command_preferences.invalid")) unless valid?(record.kind, record.key, record.value)
      record.update!(status: "confirmed", provenance: "confirmation")
      back(notice: t("billie_command_preferences.saved"))
    end

    def destroy
      scope.find(params[:id]).destroy!
      back(notice: t("billie_command_preferences.deleted"))
    end

    def reset
      scope.delete_all
      back(notice: t("billie_command_preferences.reset_done"))
    end

    private

    def scope = BillieCommand::Preference.where(user_id: current_user.id)

    # Values must point at this person's own records.
    def valid?(kind, key, value)
      return false if key.blank? || key.length > 80
      case kind
      when "account_alias" then current_user.finance_bank_accounts.exists?(id: value.to_i)
      when "default_account" then %w[expense income].include?(key) && current_user.finance_bank_accounts.exists?(id: value.to_i)
      when "category_alias", "merchant_category" then Finance::Category.names_for(current_user).include?(value)
      when "default_currency" then Finance::Fx::Registry::UNITS.key?(value)
      else false
      end
    end

    def back(**flash) = redirect_to(finance_billie_command_preferences_path, status: :see_other, **flash)
  end
end
