module ClientApi
  module V1
    # The signed-in account's profile and preferences (language, nickname, time zone).
    class AccountsController < BaseController
      before_action :authenticate_client!

      def show
        payload = {account: account_json(current_user)}
        if current_user.google_uid.present? && GoogleAssertion.configured?
          payload[:google_reauthentication] = {purposes: GoogleAssertion::REAUTH_PURPOSES}
        end
        render json: payload
      end

      def update
        if params.dig(:account, :fx)
          fields = params.require(:account).require(:fx).permit(*Finance::Fx::Preferences::FIELDS)
          Finance::Fx::Preferences.new(current_user).update!(fields.to_h.symbolize_keys)
          return render json: {account: account_json(current_user)}
        end
        attributes = params.require(:account).permit(:locale, :nickname, :time_zone)
        if attributes.key?(:locale) && attributes[:locale].present? && !I18n.available_locales.include?(attributes[:locale].to_s.to_sym)
          return render json: {error: "invalid", message: "Unsupported language."}, status: :unprocessable_content
        end
        if attributes.key?(:time_zone) && attributes[:time_zone].present? && !ActiveSupport::TimeZone[attributes[:time_zone].to_s]
          return render json: {error: "invalid", message: "Unknown time zone."}, status: :unprocessable_content
        end
        # Editing the nickname from the apps follows the same rule as the website: it can't be cleared.
        current_user.editing_nickname = true if attributes.key?(:nickname)
        if current_user.update(attributes)
          render json: {account: account_json(current_user)}
        else
          # `fields` lets the apps show their own translated message (e.g. {"nickname" => ["blank"]}).
          fields = current_user.errors.details.transform_values { |details| details.map { |detail| detail[:error].to_s } }
          render json: {error: "invalid", message: current_user.errors.full_messages.to_sentence, fields: fields}, status: :unprocessable_content
        end
      rescue ActiveRecord::RecordInvalid
        render json: {error: "invalid"}, status: :unprocessable_entity
      end
    end
  end
end
