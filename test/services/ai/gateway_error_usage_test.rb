require "test_helper"
require_relative "../../support/billie_method_stub"
require_relative "../../support/managed_ai_helpers"

# A failed provider call has already been reserved and metered; the error carries those usage event ids so
# callers (BillieCommand::SystemTwo::Interpreter) can attribute the cost.
class Ai::GatewayErrorUsageTest < ActiveSupport::TestCase
  include BillieMethodStub
  include ManagedAiHelpers

  class Http
    attr_accessor :use_ssl, :open_timeout, :read_timeout, :write_timeout, :max_retries, :ipaddr

    def request(_request) = raise(Net::ReadTimeout, "synthetic")
  end

  setup do
    @user = create(:onboarded_user, :with_managed_ai_consent)
    Finance::Profile.create!(user: @user, currency: "USD")
    @original_cache = Rails.cache
    Rails.cache = ActiveSupport::Cache::MemoryStore.new
  end

  teardown { Rails.cache = @original_cache }

  test "defaults to no usage events" do
    assert_equal [], Ai::Error.new(:failed).usage_event_ids
  end

  test "a failing gateway call surfaces the usage event ids it recorded" do
    with_managed do
      request = Ai::Request.new(task: Ai::Tasks::CHAT, instructions: "Be brief.", messages: [{role: "user", content: "Hi"}])
      error = stub_method(Net::HTTP, :new, Http.new) { assert_raises(Ai::Error) { Ai::Gateway.complete(user: @user, request: request) } }
      assert_equal :timeout, error.code
      assert_equal 1, error.usage_event_ids.size
      assert error.usage_event_ids.all?(Integer) || error.usage_event_ids.all?(String)
    end
  end
end
