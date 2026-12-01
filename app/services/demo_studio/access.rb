module DemoStudio
  # Who may use Demo Data Studio. Exactly one account, by design: not a role, entitlement or feature flag,
  # so administrators (User#developer?) and every other account are refused like anyone else.
  #
  # - eligible?: the signed-in account's stored address (read from the database, never from the request)
  #   is EMAIL. Shows the sidebar entry and lets the account prove it controls the address.
  # - authorized?: eligible AND an Operator row binds this account's id to its immutable finance_owner_uid.
  #   The row is created only after a signed link sent to EMAIL is opened by this same signed-in account,
  #   so changing another account's address to EMAIL never grants access, and a deleted-and-recreated
  #   account must prove the address again.
  #
  # Every Demo Data Studio controller action and job checks authorized? on the server for every call;
  # unauthorized callers get 404, as if the feature did not exist.
  module Access
    EMAIL = "admin@billieweather.com"

    module_function

    def eligible?(user)
      user.is_a?(User) && user.persisted? && user.platform_agent_of_id.nil? && user.finance_owner_uid.present? &&
        !user.demo? && !Workspaces.synthetic?(user) && user.email.to_s == EMAIL
    end

    def authorized?(user)
      eligible?(user) && Operator.where(user_id: user.id, finance_owner_uid: user.finance_owner_uid).exists?
    end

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
