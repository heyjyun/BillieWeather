require "test_helper"

class Finance::Connect::MockProviderTest < ActiveSupport::TestCase
  setup { @provider = Finance::Connect::MockProvider.new }

  test "provider_key is mock" do
    assert_equal "mock", Finance::Connect::MockProvider.provider_key
  end

  test "discover_institutions filters by query, country and category" do
    assert_equal 2, @provider.discover_institutions(query: "", country: nil, category: nil).size
    assert_equal ["Mock Test Bank"], @provider.discover_institutions(query: "bank", country: nil, category: nil).map { |institution| institution[:name] }
    assert_empty @provider.discover_institutions(query: "", country: "FR", category: nil)
  end

  test "initiate_consent is deterministic for the same institution_ref and idempotency_key" do
    first = @provider.initiate_consent(user: nil, institution_ref: "mock:bank", redirect_uri: "https://example.test", idempotency_key: "k1")
    second = @provider.initiate_consent(user: nil, institution_ref: "mock:bank", redirect_uri: "https://example.test", idempotency_key: "k1")
    assert_equal first[:provider_session_id], second[:provider_session_id]
    other = @provider.initiate_consent(user: nil, institution_ref: "mock:bank", redirect_uri: "https://example.test", idempotency_key: "k2")
    refute_equal first[:provider_session_id], other[:provider_session_id]
  end

  test "handle_callback always approves and returns a stable external_item_id for the same idempotency_key" do
    result = @provider.handle_callback(params: {}, idempotency_key: "k1")
    assert_equal "connected", result[:status]
    assert result[:access_token].present?
    again = @provider.handle_callback(params: {}, idempotency_key: "k1")
    assert_equal result[:external_item_id], again[:external_item_id]
  end

  test "discover_accounts returns stable synthetic accounts for the same item" do
    accounts = @provider.discover_accounts(external_item_id: "item-1", access_token: "tok")
    assert_equal 2, accounts.size
    assert_equal ["item-1-checking", "item-1-savings"], accounts.map { |account| account[:external_account_id] }
  end

  test "sync_transactions returns no_more after the first page" do
    first = @provider.sync_transactions(external_account_id: "acct-1", access_token: "tok", cursor: nil, idempotency_key: "k1")
    refute first[:has_more]
    assert_equal 2, first[:transactions].size
    second = @provider.sync_transactions(external_account_id: "acct-1", access_token: "tok", cursor: first[:next_cursor], idempotency_key: "k1")
    assert_empty second[:transactions]
  end

  test "verify_webhook accepts a correctly signed body and rejects everything else" do
    body = '{"ok":true}'
    secret = "s3cret"
    signature = OpenSSL::HMAC.hexdigest("SHA256", secret, body)
    assert @provider.verify_webhook(raw_body: body, headers: {"X-Mock-Signature" => signature}, secret: secret)
    refute @provider.verify_webhook(raw_body: body, headers: {"X-Mock-Signature" => "wrong"}, secret: secret)
    refute @provider.verify_webhook(raw_body: body, headers: {}, secret: secret)
    refute @provider.verify_webhook(raw_body: body, headers: {"X-Mock-Signature" => signature}, secret: "")
  end

  test "revoke is idempotent and never errors" do
    assert_equal "revoked", @provider.revoke(external_item_id: "item-1", access_token: "tok")[:status]
    assert_equal "revoked", @provider.revoke(external_item_id: "item-1", access_token: "tok")[:status]
  end
end
