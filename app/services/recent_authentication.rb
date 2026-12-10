# Recent reauthentication for irreversible actions: deleting the account, erasing the financial data
# (docs/architecture/account-reauthentication.md).
#
# A live session and a typed email address are not enough: a copied cookie, a leaked app token or an unattended
# browser has both. The person proves again, now, that they hold one of the account's sign-in methods:
#
#   password  the current password, typed with the request. Always accepted when it is right: a password that was
#             generated for a Google account was never shown to anyone, so nobody can type it.
#   Google    a Google confirmation for the account's own Google identity, made for this purpose on this session
#             within WINDOW, and used once (website: user_sessions.reauth_*, written by GoogleReauthentication;
#             apps: a single-use identity assertion, ClientApi::GoogleAssertion).
#
# Which of the two the page offers follows what is known about the account (users.password_chosen_at, google_uid):
#
#   password known to be the person's own, no Google   password
#   password known, Google linked                      password or Google
#   password not known to be the person's, Google      Google or password (existing rows: provenance unknown)
#   password not known, no Google                      password (nothing weaker exists; a reset email sets one)
#
# Wrong passwords count toward the account lockout (Devise lockable), exactly as on the sign-in page, so a
# session cannot be used to guess the password without limit.
module RecentAuthentication
  WINDOW = 10.minutes
  PURPOSES = %w[account_deletion financial_data_deletion].freeze

  class << self
    # Records a Google confirmation on one session. `google_uid` is the verified subject; it must be this
    # account's. Returns true when recorded.
    def google_verified!(user_session, user:, google_uid:, purpose:)
      return false unless user_session && PURPOSES.include?(purpose) && user_session.user_id == user.id
      return false unless same_identity?(user, google_uid)
      now = Time.current
      UserSession.where(id: user_session.id, revoked_at: nil).update_all(reauth_purpose: purpose, reauth_verified_at: now, updated_at: now) == 1
    end

    # True while a confirmation for this purpose is waiting to be used. Reading does not use it up.
    def google_verified?(user_session, purpose)
      user_session.present? && live(user_session, purpose).exists?
    end

    # Uses the confirmation up. One conditional UPDATE: two requests cannot both spend it.
    def consume_google!(user_session, purpose)
      return false unless user_session
      live(user_session, purpose).update_all(reauth_purpose: nil, reauth_verified_at: nil) == 1
    end

    # Login History (docs/operations/LOGIN_HISTORY.md): a password typed to confirm an irreversible action, right
    # or wrong. A Google confirmation is recorded where it is verified (GoogleReauthentication); an attempt with
    # no proof at all is not an authentication attempt.
    def audit(check, request:, user:, session_id: nil)
      return unless check.method_used
      method = "#{check.method_used}_reauth"
      if check.error
        LoginEvents::Recorder.failure(request: request, user: user, method: method, reason: check.error)
      elsif check.method_used != :google || session_id.nil?
        LoginEvents::Recorder.record(request: request, user: user, status: "success", method: method, session_id: session_id)
      end
    end

    def same_identity?(user, google_uid)
      user.google_uid.present? && google_uid.is_a?(String) &&
        ActiveSupport::SecurityUtils.secure_compare(user.google_uid, google_uid)
    end

    private

    def live(user_session, purpose)
      UserSession.active.where(id: user_session.id, reauth_purpose: purpose).where("reauth_verified_at > ?", WINDOW.ago)
    end
  end

  # One attempt to pass. `user_session` is the website session making the request; `google_assertion` is what an
  # app sends instead (it has no browser redirect to come back from).
  class Check
    # error: :wrong_password, :locked or :required after a refused #pass?. method_used: :password or :google.
    attr_reader :error, :method_used

    def initialize(user, purpose:, password: nil, user_session: nil, google_assertion: nil)
      raise ArgumentError, purpose.to_s unless PURPOSES.include?(purpose)
      @user = user
      @purpose = purpose
      @password = password.is_a?(String) ? password : ""
      @user_session = user_session
      @google_assertion = google_assertion.is_a?(String) ? google_assertion : ""
    end

    # Explore Demo accounts hold synthetic data and have no sign-in method to prove.
    def exempt? = @user.demo?

    def google_offered? = !exempt? && @user.google_uid.present?

    def password_offered? = !exempt? && (@user.password_chosen_at.present? || @user.google_uid.blank?)

    # The password field is required only when it is the one way through.
    def password_only? = password_offered? && !google_offered?

    def google_confirmed? = google_offered? && RecentAuthentication.google_verified?(@user_session, @purpose)

    def pass?
      return true if exempt?
      if @password.present?
        @method_used = :password
        return password_proof
      end
      if google_offered? && (RecentAuthentication.consume_google!(@user_session, @purpose) || assertion_proof)
        @method_used = :google
        return true
      end
      @method_used = :google if @google_assertion.present?
      @error = :required
      false
    end

    private

    def password_proof
      return true if @user.valid_for_authentication? { @user.valid_password?(@password) }
      @error = @user.access_locked? ? :locked : :wrong_password
      false
    end

    def assertion_proof
      return false if @google_assertion.empty?
      claims = ClientApi::GoogleAssertion.verify_reauthentication!(@google_assertion, purpose: @purpose)
      claims.user_id == @user.id && RecentAuthentication.same_identity?(@user, claims.google_uid) &&
        ClientApi::GoogleAssertion.consume!(claims)
    rescue ClientApi::GoogleAssertion::Invalid
      false
    end
  end
end
