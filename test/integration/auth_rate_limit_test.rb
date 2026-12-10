require "test_helper"

class AuthRateLimitTest < ActionDispatch::IntegrationTest
  PASSWORD = "FreshF0rm!ExistingAccount&2026"
  IP = {"REMOTE_ADDR" => "198.51.100.44"}.freeze

  setup do
    @user = create(:onboarded_user, password: PASSWORD, password_confirmation: PASSWORD)
    # The test cache is a NullStore; count in a real store (as demo_mode_test.rb does).
    @store = ActionController::Base.cache_store
    memory = ActiveSupport::Cache::MemoryStore.new
    @store.define_singleton_method(:increment) { |*args, **options| memory.increment(*args, **options) }
  end

  teardown do
    @store.singleton_class.send(:remove_method, :increment) if @store.singleton_class.method_defined?(:increment, false)
  end

  test "web sign-in is limited per network with a normal redirect, not a crash" do
    10.times do
      post user_session_path, params: {user: {email: @user.email, password: "wrong-password"}}, env: IP
      assert_response :unprocessable_content # Devise re-renders the form for a bad password
    end
    post user_session_path, params: {user: {email: @user.email, password: PASSWORD}}, env: IP
    assert_redirected_to new_user_session_path
    assert_equal I18n.t("billie.auth.rate_limited"), flash[:alert]
    assert_nil session["warden.user.user.key"], "a throttled request must not authenticate"
  end

  test "a throttled sign-in speaks the visitor's language, not the default locale" do
    10.times { post user_session_path, params: {user: {email: @user.email, password: "wrong-password"}}, env: IP }
    post user_session_path, params: {user: {email: @user.email, password: PASSWORD}}, env: IP.merge("HTTP_ACCEPT_LANGUAGE" => "ja")
    assert_redirected_to new_user_session_path
    assert_equal I18n.t("billie.auth.rate_limited", locale: :ja), flash[:alert]
    assert_not_equal I18n.t("billie.auth.rate_limited", locale: :en), flash[:alert]
  end

  test "a throttled password reset speaks the visitor's language" do
    10.times { |i| post user_password_path, params: {user: {email: "q#{i}@example.com"}}, env: IP }
    post user_password_path, params: {user: {email: "z@example.com"}}, env: IP.merge("HTTP_ACCEPT_LANGUAGE" => "ja")
    assert_equal I18n.t("billie.auth.rate_limited", locale: :ja), flash[:alert]
  end

  test "password reset is limited per address and per network" do
    5.times do
      post user_password_path, params: {user: {email: "someone@example.com"}}, env: IP
      assert_not_equal I18n.t("billie.auth.rate_limited"), flash[:alert]
    end
    post user_password_path, params: {user: {email: " Someone@Example.com "}}, env: {"REMOTE_ADDR" => "203.0.113.5"}
    assert_redirected_to new_user_password_path
    assert_equal I18n.t("billie.auth.rate_limited"), flash[:alert]
  end

  test "password reset is limited per network across addresses" do
    10.times { |i| post user_password_path, params: {user: {email: "p#{i}@example.com"}}, env: IP }
    post user_password_path, params: {user: {email: "fresh@example.com"}}, env: IP
    assert_redirected_to new_user_password_path
    assert_equal I18n.t("billie.auth.rate_limited"), flash[:alert]
  end

  test "app sign-in says locked only after the correct password" do
    @user.lock_access!
    post "/api/client/v1/session", params: {email: @user.email, password: "wrong"}, as: :json
    assert_response :unauthorized
    assert_equal "invalid_credentials", response.parsed_body["error"]
    post "/api/client/v1/session", params: {email: "nobody-here@example.com", password: "wrong"}, as: :json
    assert_equal "invalid_credentials", response.parsed_body["error"]
    post "/api/client/v1/session", params: {email: @user.email, password: PASSWORD}, as: :json
    assert_response :unauthorized
    assert_equal "locked", response.parsed_body["error"]
  end
end
