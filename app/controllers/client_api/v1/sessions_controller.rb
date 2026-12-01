module ClientApi
  module V1
    # Sign in with an existing BillieWeather account (email + password, plus a
    # two-factor code when the account requires one). Uses Devise's own checks, so
    # failed attempts count toward the usual account lockout.
    #
    # `google` signs in with a single-use assertion from the identity service instead of a password
    # (passwordless "Sign in with Google" in the apps; ClientApi::GoogleAssertion). Same rate limit
    # (one shared counter), same account rules, same session token. Two-factor accounts are refused, as
    # GoogleSignIn#verify_login_allowed! does on the website: they sign in with email, password and code.
    class SessionsController < BaseController
      rate_limit to: 10, within: 1.minute, by: -> { request.remote_ip }, only: [:create, :google],
        with: -> { render json: {error: "rate_limited"}, status: :too_many_requests }
      rate_limit to: 30, within: 1.minute, by: -> { request.remote_ip }, only: :revoke_by_digest, name: "revoke",
        with: -> { render json: {error: "rate_limited"}, status: :too_many_requests }
      before_action :authenticate_client!, only: :destroy_others

      def create
        email = params.require(:email).to_s.strip.downcase
        password = params.require(:password).to_s
        user = User.find_by(email: email, platform_agent_of_id: nil)

        @login_method = "app_password"
        unless user&.valid_for_authentication? { user.valid_password?(password) }
          error = user&.access_locked? ? "locked" : "invalid_credentials"
          record_login_failure(error, user: user, email: email)
          return render json: {error: error}, status: :unauthorized
        end
        return if refuse_inactive(user) || refuse_without_otp(user)

        issue_session(user)
      end

      def google
        @login_method = "app_google"
        claims = ClientApi::GoogleAssertion.verify!(params.require(:assertion))
        user = User.find_by(id: claims.user_id, platform_agent_of_id: nil)
        # The identity behind the assertion must still be this account's Google identity and address.
        unless user && user.google_uid.present? && ActiveSupport::SecurityUtils.secure_compare(user.google_uid, claims.google_uid) &&
            user.email.to_s.strip.downcase == claims.email
          record_login_failure("invalid_assertion", user: user)
          return render json: {error: "invalid_assertion"}, status: :unauthorized
        end
        if user.access_locked?
          record_login_failure("locked", user: user)
          return render json: {error: "locked"}, status: :unauthorized
        end
        return if refuse_inactive(user)
        if user.respond_to?(:otp_required_for_login) && user.otp_required_for_login
          record_login_failure("authentication_code_required", user: user)
          return render json: {error: "authentication_code_required"}, status: :forbidden
        end
        unless ClientApi::GoogleAssertion.consume!(claims)
          record_login_failure("invalid_assertion", user: user)
          return render json: {error: "invalid_assertion"}, status: :unauthorized
        end

        issue_session(user)
      rescue ClientApi::GoogleAssertion::Invalid => error
        if error.code == "google_unavailable"
          render json: {error: "google_unavailable"}, status: :service_unavailable
        else
          render json: {error: error.code}, status: :unauthorized
        end
      end

      # Same rule as the website: an account Devise considers inactive (locked, or an unconfirmed
      # email if confirmation is ever required) gets no app token. SessionToken.authenticate
      # enforces this on every later request too; this keeps the first response consistent.
      private def refuse_inactive(user)
        return false if user.active_for_authentication?
        record_login_failure((user.inactive_message == :unconfirmed) ? "unconfirmed" : "locked", user: user)
        render json: {error: (user.inactive_message == :unconfirmed) ? "unconfirmed" : "locked"}, status: :unauthorized
        true
      end

      # Renders the refusal and returns true when the account needs a two-factor code that is missing or wrong.
      private def refuse_without_otp(user)
        return false unless user.respond_to?(:otp_required_for_login) && user.otp_required_for_login
        # Fail closed where this deployment cannot verify codes (no encryption keys): never a password-only
        # session for an account that requires a code, and no 500 from an unreadable otp_secret.
        unless two_factor_authentication_enabled?
          Rails.logger.warn("App sign-in refused: two-factor account, but two-factor verification is not configured here")
          record_login_failure("two_factor_unavailable", user: user)
          render json: {error: "two_factor_unavailable"}, status: :service_unavailable
          return true
        end
        code = params[:otp_attempt].to_s.strip
        if code.empty?
          render json: {error: "otp_required"}, status: :unauthorized
          return true
        end
        valid = user.validate_and_consume_otp!(code) || (user.respond_to?(:invalidate_otp_backup_code!) && user.invalidate_otp_backup_code!(code))
        if valid
          @login_method = "app_password_two_factor"
          return false
        end
        error = record_failed_otp(user) ? "locked" : "invalid_otp"
        record_login_failure(error, user: user, method: "app_password_two_factor")
        render json: {error: error}, status: :unauthorized
        true
      end

      private def issue_session(user)
        user.reset_failed_attempts! # a complete sign-in, as on the website
        token, expires_at = ClientApi::SessionToken.issue(user)
        user.update_columns(last_seen_at: Time.current)
        LoginEvents::Recorder.record(request: request, user: user, status: "success", method: @login_method || "app_session",
          session_id: UserSession.where(token_digest: UserSession.digest(token), kind: "app").pick(:id))
        render json: {token: token, expires_at: expires_at.iso8601, account: account_json(user)}, status: :created
      end

      # Login History (LoginEvents::Recorder): never the password, code, assertion or token.
      private def record_login_failure(reason, user: nil, email: nil, method: @login_method || "app_password")
        LoginEvents::Recorder.failure(request: request, user: user, email: email, method: method, reason: reason)
      end

      # A wrong two-factor code counts toward the same lockout as a wrong password, so knowing
      # the password does not allow unlimited code guesses. Returns whether the account is now locked.
      private def record_failed_otp(user)
        user.increment_failed_attempts
        user.lock_access! if user.failed_attempts >= User.maximum_attempts && !user.access_locked?
        user.access_locked?
      end

      # Ends this app's session on the server. Always 204, so a retried or repeated sign-out succeeds
      # and the answer says nothing about whether the token was valid.
      def destroy
        UserSession.revoke_secret(bearer_token, kind: "app")
        head :no_content
      end

      # Finishes a sign-out that was made offline. The app kept only the token's SHA-256 digest, which
      # opens nothing; all it can do is end that one session. Same answer for every input.
      def revoke_by_digest
        UserSession.revoke_digest(params[:token_digest], kind: "app")
        head :no_content
      end

      # "Sign out other sessions": every other app and browser of this account, but not this app.
      def destroy_others
        render json: {revoked: UserSession.revoke_all!(current_user, reason: "signed_out_elsewhere", keep: current_session)}
      end
    end
  end
end
