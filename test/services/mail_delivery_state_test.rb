require "test_helper"
require_relative "../support/billie_method_stub"

class MailDeliveryStateTest < ActiveSupport::TestCase
  include BillieMethodStub

  setup do
    @original = ENV.values_at("BILLIE_MAIL_DELIVERY", "POSTMARK_API_TOKEN", "MAIL_FROM")
  end

  teardown do
    %w[BILLIE_MAIL_DELIVERY POSTMARK_API_TOKEN MAIL_FROM].zip(@original).each { |name, value| value.nil? ? ENV.delete(name) : ENV[name] = value }
  end

  def configure(mode:, token: "configured-token", sender: "verified@example.com")
    {"BILLIE_MAIL_DELIVERY" => mode, "POSTMARK_API_TOKEN" => token, "MAIL_FROM" => sender}.each { |k, v| v.nil? ? ENV.delete(k) : ENV[k] = v }
  end

  test "only the exact suspended value suspends, and a complete Postmark configuration stays available otherwise" do
    stub_method(Rails.env, :production?, true) do
      configure(mode: nil)
      assert MailDeliveryState.available?
      configure(mode: "postmark")
      assert MailDeliveryState.available?
      configure(mode: "suspended")
      assert MailDeliveryState.suspended?
      refute MailDeliveryState.available?
      configure(mode: nil, token: nil)
      refute MailDeliveryState.available?
    end
  end

  test "suspended sends no welcome mail and no security notice even with Postmark fully configured" do
    user = create(:user)
    configure(mode: "suspended")
    stub_method(Rails.env, :production?, true) do
      stub_method(Net::HTTP, :new, ->(*) { flunk "Suspended mail must not contact Postmark" }) do
        assert_no_difference("ActionMailer::Base.deliveries.length") { user.send_welcome_email }
        assert_no_difference("ActionMailer::Base.deliveries.length") { AccountSecurityNotice.deliver(user, :new_sign_in) }
      end
    end
  end

  test "suspended refuses password recovery and hides the forgot-password link" do
    configure(mode: "suspended")
    stub_method(Rails.env, :production?, true) do
      stub_method(Net::HTTP, :new, ->(*) { flunk "Suspended mail must not contact Postmark" }) do
        integration = ActionDispatch::Integration::Session.new(Rails.application)
        integration.get "/users/password/new"
        assert_equal 303, integration.response.status
        assert_equal "/users/sign_in", URI(integration.response.location).path
        integration.get "/users/sign_in"
        assert_not_includes integration.response.body, "/users/password/new"
      end
    end
  end
end
