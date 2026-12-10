module ClientApi
  module V1
    # Sign in with an existing BillieWeather account (email + password). Uses Devise's own checks, so
    # failed attempts count toward the usual account lockout.
    #
    # `google` signs in with a single-use assertion from the identity service instead of a password
    # (passwordless "Sign in with Google" in the apps; ClientApi::GoogleAssertion). Same rate limit
    # (one shared counter), same account rules, same session token.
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
        password_ok = false
        # An unknown address costs one bcrypt comparison too, so the response time does not reveal which
        # addresses have an account.
        compare_dummy_password(password) unless user
        unless user&.valid_for_authentication? { password_ok = user.valid_password?(password) }
          # "locked" is revealed only to someone who proved the password; otherwise a locked address would be
          # distinguishable from an unknown one (account-existence oracle).
          error = (user&.access_locked? && password_ok) ? "locked" : "invalid_credentials"
          record_login_failure(error, user: user, email: email)
          return render json: {error: error}, status: :unauthorized
        end
        return if refuse_inactive(user)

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

      # Same cost as checking a real account's password (Devise's own comparison and stretches). A password bcrypt
      # cannot hash (a NUL byte) is refused by valid_password? without hashing, for known and unknown addresses alike.
      DUMMY_PASSWORD_DIGEST = Concurrent::Delay.new { Devise::Encryptor.digest(User, SecureRandom.hex(32)) }
      private def compare_dummy_password(password)
        return if password.include?("\0")
        Devise::Encryptor.compare(User, DUMMY_PASSWORD_DIGEST.value, password)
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
