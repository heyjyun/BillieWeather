module DemoStudio
  # Who may use Demo Data Studio (owner policy 2026-12-01): administrators, by the same server-side rule as every
  # other administrator page (User#developer?: an ordinary signed-in session of an account listed in
  # BILLIE_ADMIN_OWNER_IDS). In Production that is admin@billieweather.com (user 9). No emailed binding, OTP or other
  # extra step is required. Synthetic workspace users and Explore Demo accounts are never eligible.
  #
  # eligible? and authorized? are the same rule; both names stay because controllers, jobs and helpers call them.
  # The emailed binding (Operator rows, bind!) is no longer required for access and is kept only so existing
  # rows and links stay valid. Every Demo Data Studio controller action and job checks authorized? on the server
  # for every call; unauthorized callers get 404, as if the feature did not exist.
  module Access
    EMAIL = "admin@billieweather.com"

    module_function

    def eligible?(user)
      user.is_a?(User) && user.persisted? && !Workspaces.synthetic?(user) && user.developer?
    end

    def authorized?(user) = eligible?(user)

    # Records the ownership proof. Raises unless the token was issued to this exact account and is unexpired.
    def bind!(user, token)
      payload = verifier.verified(token.to_s, purpose: :demo_studio_bind)
      raise ActiveSupport::MessageVerifier::InvalidSignature unless eligible?(user) && payload.is_a?(Hash) &&
        payload["user_id"] == user.id && payload["uid"] == user.finance_owner_uid && payload["email"] == user.email
      Operator.find_or_create_by!(user_id: user.id) do |operator|
        operator.finance_owner_uid = user.finance_owner_uid
        operator.verified_email = user.email
        operator.verified_at = Time.current
      end
    end

    def bind_token(user, expires_in: 30.minutes)
      verifier.generate({"user_id" => user.id, "uid" => user.finance_owner_uid, "email" => user.email}, purpose: :demo_studio_bind, expires_in: expires_in)
    end

    def verifier = Rails.application.message_verifier("demo_studio_operator_binding")
  end
end
