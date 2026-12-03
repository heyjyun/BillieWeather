require "test_helper"

class Finance::Connect::ProviderRegistryTest < ActiveSupport::TestCase
  test "the mock provider is registered in this app's own test runs" do
    assert_equal({"mock" => Finance::Connect::MockProvider}, Finance::Connect::ProviderRegistry.registered_providers)
  end

  def with_env(name)
    original = Rails.env
    Rails.define_singleton_method(:env) { ActiveSupport::StringInquirer.new(name) }
    yield
  ensure
    Rails.define_singleton_method(:env) { original }
  end

  test "no provider is registered outside test env, even with no explicit opt-in" do
    with_env("production") do
      assert_equal({}, Finance::Connect::ProviderRegistry.registered_providers)
    end
  end

  test "the explicit in-process test-harness flag is the only other way in, and only turns on mock" do
    with_env("production") do
      assert_equal({}, Finance::Connect::ProviderRegistry.registered_providers)
      Rails.application.config.x.finance_connect_test_harness = true
      assert_equal({"mock" => Finance::Connect::MockProvider}, Finance::Connect::ProviderRegistry.registered_providers)
    end
  ensure
    Rails.application.config.x.finance_connect_test_harness = nil
  end

  test "no real provider key (plaid, mx, finicity, truelayer, salt_edge) is ever registered" do
    %w[plaid mx finicity truelayer salt_edge].each do |key|
      refute Finance::Connect::ProviderRegistry.registered_providers.key?(key)
    end
  end
end
