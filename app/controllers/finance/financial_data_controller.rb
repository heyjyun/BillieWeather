module Finance
  # Privacy & Data → "Delete my financial data". Only ever acts on the signed-in person;
  # it takes no id, so there is no way to point it at someone else's records.
  class FinancialDataController < BaseController
    def destroy
      confirmation = params.dig(:financial_data, :confirm_email)
      unless confirmation.is_a?(String) && confirmation.strip.casecmp?(current_user.email.to_s)
        return redirect_to settings_anchor_path("settings-privacy"), status: :see_other, alert: t("billie.privacy.confirmation_mismatch")
      end

      # A live session and the typed address are not enough to erase everything (RecentAuthentication).
      reauthentication = RecentAuthentication::Check.new(current_user, purpose: "financial_data_deletion",
        password: params.dig(:financial_data, :current_password), user_session: UserWebSession.current(request.env["warden"]))
      passed = reauthentication.pass?
      RecentAuthentication.audit(reauthentication, request: request, user: current_user, session_id: UserWebSession.current(request.env["warden"])&.id)
      unless passed
        return redirect_to settings_anchor_path("settings-privacy"), status: :see_other, alert: t("billie.reauth.#{reauthentication.error}")
      end

      counts = DataDeletion.call(user: current_user)
      Rails.logger.info("Financial data deleted for user #{current_user.id}: #{counts.values.sum} rows")
      redirect_to settings_anchor_path("settings-privacy"), status: :see_other, notice: t("billie.privacy.data.deleted")
    rescue ActiveRecord::ActiveRecordError => error
      Rails.logger.error("Financial data deletion failed for user #{current_user.id}: #{error.class}")
      redirect_to settings_anchor_path("settings-privacy"), status: :see_other, alert: t("billie.privacy.data.failed")
    end
  end
end
