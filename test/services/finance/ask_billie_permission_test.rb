require "test_helper"
require "support/billie_method_stub"
require "support/managed_ai_helpers"

# Ask Billie's account-level financial-data permission and how Ai::Policy / Ai::Tools enforce it.
# Provider calls are MOCKED (Ai::Gateway or the transport is replaced); nothing leaves the process.
class Finance::AskBilliePermissionTest < ActiveSupport::TestCase
  include BillieMethodStub
  include ManagedAiHelpers

  setup do
    @user = create(:onboarded_user)
  end

  test "three states, persisted on the account, with the time of the last change" do
    assert_equal "not_configured", Finance::AskBilliePermission.state(@user)
    refute Finance::AskBilliePermission.configured?(@user)
    assert_equal "denied", Finance::AskBilliePermission.update!(@user, "denied")
    assert_equal "denied", Finance::AskBilliePermission.state(User.find(@user.id))
    changed = @user.reload.ask_billie_financial_access_at
    assert changed
    assert_equal "allowed", Finance::AskBilliePermission.update!(@user, :allowed)
    assert Finance::AskBilliePermission.allowed?(User.find(@user.id))
    assert_raises(ArgumentError) { Finance::AskBilliePermission.update!(@user, "not_configured") }
    assert_raises(ArgumentError) { Finance::AskBilliePermission.update!(@user, "yes") }
    assert_raises(ActiveRecord::StatementInvalid) { @user.update_column(:ask_billie_financial_access, "maybe") }
  end

  test "the Ask Billie decision is consent only for Ask Billie calls, and never overrides BillieWeather AI turned off" do
    with_managed do
      Finance::AskBilliePermission.update!(@user, "denied")
      refute Ai::Router.available?(@user, Ai::Tasks::CHAT), "other AI features keep the global consent"
      assert Finance::AskBillieGlobal.scope { Ai::Router.available?(@user, Ai::Tasks::CHAT) }
      Ai::Preference.for(@user).update!(managed_ai_enabled: false)
      refute Finance::AskBillieGlobal.scope { Ai::Router.available?(@user, Ai::Tasks::CHAT) }
    end
  end

  test "without the allowed permission Ask Billie cannot build financial tools, even if a caller tries" do
    executor = Object.new
    def executor.actions = []
    %w[not_configured denied].each do |state|
      Finance::AskBilliePermission.update!(@user, state) unless state == "not_configured"
      error = assert_raises(Ai::Error) do
        Finance::AskBillieGlobal.scope { Ai::Tools.new(user: @user, executor: executor, read_only: true) }
      end
      assert_equal :consent_required, error.code
    end
    Finance::AskBilliePermission.update!(@user, "allowed")
    assert Finance::AskBillieGlobal.scope { Ai::Tools.new(user: @user, executor: executor, read_only: true) }
    assert Ai::Tools.new(user: create(:onboarded_user), executor: executor, read_only: true), "other surfaces are unaffected"
  end

  test "financial access needs the permission; the mode never comes from the caller" do
    with_managed do
      assistant = Finance::AskBillieGlobal.new(@user)
      refute assistant.financial_access?
      Finance::AskBilliePermission.update!(@user, "denied")
      refute assistant.financial_access?
      Finance::AskBilliePermission.update!(@user, "allowed")
      assert assistant.financial_access?
      refute_includes Finance::AskBillieGlobal.instance_method(:ask).parameters.map(&:last), :financial_context
    end
  end

  test "availability reasons are specific and actionable" do
    assistant = Finance::AskBillieGlobal.new(@user)
    assert_equal({available: false, reason: "service_unavailable"}, assistant.availability.slice(:available, :reason))
    with_managed do
      assert_equal "permission_required", assistant.availability[:reason]
      Finance::AskBilliePermission.update!(@user, "denied")
      assert assistant.availability[:available]
      Ai::Preference.for(@user).update!(managed_ai_enabled: false)
      assert_equal "ai_disabled", assistant.availability[:reason]
    end
  end

  test "Production keeps real-data AI closed unless the owner sets BILLIE_PRODUCTION_AI_LIVE=1" do
    previous = ENV[Ai::CredentialRegistry::PRODUCTION_SWITCH]
    stub_method(Ai::LayerConfig, :environment, "production") do
      ENV[Ai::CredentialRegistry::PRODUCTION_SWITCH] = nil
      refute Ai::CredentialRegistry.live_enabled?
      ENV[Ai::CredentialRegistry::PRODUCTION_SWITCH] = "true"
      refute Ai::CredentialRegistry.live_enabled?
      ENV[Ai::CredentialRegistry::PRODUCTION_SWITCH] = "1"
      assert Ai::CredentialRegistry.live_enabled?
    end
  ensure
    ENV[Ai::CredentialRegistry::PRODUCTION_SWITCH] = previous
  end
end
