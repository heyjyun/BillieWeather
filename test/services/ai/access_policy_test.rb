require "test_helper"
require "support/billie_method_stub"
require "support/managed_ai_helpers"

# The owner's temporary open-access window (Ai::AccessPolicy, BILLIE_AI_OPEN_ACCESS_UNTIL). Provider calls are
# not made; only admission is checked.
class Ai::AccessPolicyTest < ActiveSupport::TestCase
  include BillieMethodStub
  include ManagedAiHelpers

  setup do
    @user = create(:onboarded_user, :with_managed_ai_consent)
    @previous = ENV[Ai::AccessPolicy::OPEN_UNTIL]
  end

  teardown { ENV[Ai::AccessPolicy::OPEN_UNTIL] = @previous }

  def open_until(value) = ENV[Ai::AccessPolicy::OPEN_UNTIL] = value

  test "the window is read from the server setting and ends on its own" do
    open_until(nil)
    refute Ai::AccessPolicy.open?
    open_until("not a time")
    refute Ai::AccessPolicy.open?, "an unparseable setting never opens access"
    open_until("2026-12-02T10:00:00Z")
    assert Ai::AccessPolicy.open?(Time.utc(2026, 12, 2, 9, 59))
    refute Ai::AccessPolicy.open?(Time.utc(2026, 12, 2, 10, 0)), "the normal policy returns at the deadline"
  end

  test "a deadline further away than MAX_WINDOW never opens access (PWA-183)" do
    now = Time.utc(2026, 12, 10, 12)
    open_until((now + Ai::AccessPolicy::MAX_WINDOW).iso8601)
    assert Ai::AccessPolicy.open?(now)
    open_until((now + Ai::AccessPolicy::MAX_WINDOW + 1).iso8601)
    refute Ai::AccessPolicy.open?(now), "a window longer than MAX_WINDOW is refused"
    open_until("2099-01-01T00:00:00Z")
    refute Ai::AccessPolicy.open?(now), "a far-future value cannot disable the gates for good"
    assert Ai::AccessPolicy.open?(Time.utc(2098, 12, 25)), "it opens only once the deadline is within reach"
  end

  test "inside the window plan allowances and personal limits do not refuse; outside they do" do
    with_managed do
      Ai::Plan.free.update!(monthly_request_allowance: 0, monthly_token_allowance: 0)
      Ai::Preference.for(@user).tap { |p| p.update!(monthly_token_limit: 0, monthly_spend_limit_micros: 0) }
      target = Ai::LayerConfig.target("S3")
      preference = Ai::Preference.for(@user)

      open_until(1.hour.ago.iso8601)
      error = assert_raises(Ai::Error) { Ai::Policy.check!(@user, preference, target) }
      assert_equal :limit_reached, error.code

      open_until(1.hour.from_now.iso8601)
      assert Ai::Policy.check!(@user, preference, target)
      assert Ai::Router.available?(@user, Ai::Tasks::CHAT)
    end
  end

  test "the window never overrides consent, the AI switch, the demo exclusion or financial-data permission" do
    open_until(1.hour.from_now.iso8601)
    with_managed do
      newcomer = create(:onboarded_user)
      refute Ai::Router.available?(newcomer, Ai::Tasks::CHAT), "no consent, no AI"
      Ai::Preference.for(@user).update!(managed_ai_enabled: false)
      refute Ai::Router.available?(@user, Ai::Tasks::CHAT), "BillieWeather AI turned off stays off"
      Finance::AskBilliePermission.update!(newcomer, "denied")
      refute Finance::AskBillieGlobal.new(newcomer).financial_access?
    end
  end

  test "unpriced models are never refused inside the window" do
    previous = ENV["BILLIE_AI_BLOCK_UNPRICED"]
    ENV["BILLIE_AI_BLOCK_UNPRICED"] = "1"
    open_until(nil)
    assert Ai::PricingRegistry.block_unpriced?
    open_until(1.hour.from_now.iso8601)
    refute Ai::PricingRegistry.block_unpriced?
  ensure
    ENV["BILLIE_AI_BLOCK_UNPRICED"] = previous
  end
end
