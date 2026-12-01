require "test_helper"
require "support/community_support_helpers"

# Exactly one account, bound to its immutable id after proving its address (DemoStudio::Access).
class DemoStudio::AccessTest < ActiveSupport::TestCase
  include CommunitySupportHelpers

  setup { @admin = create(:onboarded_user, email: DemoStudio::Access::EMAIL, usage_region: "US") }

  test "only the exact stored address is eligible, and only a confirmed binding authorizes" do
    assert DemoStudio::Access.eligible?(@admin)
    refute DemoStudio::Access.authorized?(@admin)
    DemoStudio::Access.bind!(@admin, DemoStudio::Access.bind_token(@admin))
    assert DemoStudio::Access.authorized?(@admin)
    other = create(:onboarded_user, email: "Admin@BillieWeather.co", usage_region: "US")
    refute DemoStudio::Access.eligible?(other)
    refute DemoStudio::Access.authorized?(nil)
  end

  test "administrators are not authorized by their role" do
    developer = create(:onboarded_user, usage_region: "US", otp_secret: User.generate_otp_secret, otp_required_for_login: true)
    with_env("BILLIE_ADMIN_OWNER_IDS" => developer.finance_owner_uid) do
      assert developer.developer?
      refute DemoStudio::Access.eligible?(developer)
      refute DemoStudio::Access.authorized?(developer)
    end
  end

  test "a binding follows the immutable id: another account moved onto the address is not authorized" do
    DemoStudio::Access.bind!(@admin, DemoStudio::Access.bind_token(@admin))
    @admin.update_columns(email: "former-admin@example.com")
    impostor = create(:onboarded_user, usage_region: "US")
    impostor.update_columns(email: DemoStudio::Access::EMAIL)
    assert DemoStudio::Access.eligible?(impostor.reload)
    refute DemoStudio::Access.authorized?(impostor)
  end

  test "a token works only for the account it was issued to, and only until it expires" do
    other = create(:onboarded_user, usage_region: "US")
    token = DemoStudio::Access.bind_token(@admin)
    assert_raises(ActiveSupport::MessageVerifier::InvalidSignature) { DemoStudio::Access.bind!(other, token) }
    expired = DemoStudio::Access.bind_token(@admin, expires_in: 1.minute)
    travel 2.minutes do
      assert_raises(ActiveSupport::MessageVerifier::InvalidSignature) { DemoStudio::Access.bind!(@admin, expired) }
    end
    assert_raises(ActiveSupport::MessageVerifier::InvalidSignature) { DemoStudio::Access.bind!(@admin, "forged") }
    refute DemoStudio::Access.authorized?(@admin)
  end

  test "synthetic workspace users and Explore Demo users are never eligible" do
    workspace_user = create(:onboarded_user, email: "ws-x@#{DemoStudio::Workspaces::DOMAIN}", usage_region: "US")
    refute DemoStudio::Access.eligible?(workspace_user)
    assert DemoStudio::Workspaces.synthetic?(workspace_user)
  end
end
