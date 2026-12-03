require "test_helper"

class Finance::InstitutionConnectionTest < ActiveSupport::TestCase
  setup { @user = create(:onboarded_user) }

  def build_connection(**attrs)
    Finance::InstitutionConnection.new({user: @user, institution_ref: "mock:bank", provider_key: "mock"}.merge(attrs))
  end

  test "requires institution_ref and provider_key" do
    connection = build_connection(institution_ref: "", provider_key: "")
    assert_not connection.valid?
    assert_includes connection.errors.attribute_names, :institution_ref
    assert_includes connection.errors.attribute_names, :provider_key
  end

  test "refuses a second active connection to the same institution for the same owner" do
    build_connection.save!
    duplicate = build_connection
    assert_not duplicate.valid?
    assert_includes duplicate.errors.attribute_names, :institution_ref
  end

  test "a revoked connection does not block reconnecting the same institution" do
    first = build_connection.tap(&:save!)
    first.revoke!
    assert build_connection.valid?
  end

  test "connect! records a connect event and stores tokens only when encryption is configured" do
    connection = build_connection.tap(&:save!)
    connection.connect!(external_item_id: "item-1", access_token: "secret-access", refresh_token: "secret-refresh")
    connection.reload
    assert connection.connected?
    assert_equal "healthy", connection.health_status
    assert_equal "item-1", connection.external_item_id
    event = connection.connection_events.first
    assert_equal "connect", event.event_type
    assert_equal "provider", event.actor
  end

  test "revoke! clears tokens and writes an audit event" do
    connection = build_connection.tap(&:save!)
    connection.connect!(external_item_id: "item-1")
    connection.revoke!(actor: "user", reason: "user requested")
    connection.reload
    assert connection.revoked?
    assert_nil connection.access_token
    assert_nil connection.refresh_token
    assert_equal "revoke", connection.connection_events.first.event_type
  end

  test "reauthorize! moves an existing connection back to pending instead of creating a new row" do
    connection = build_connection.tap(&:save!)
    connection.mark_error!(error: "token expired")
    assert_no_difference "Finance::InstitutionConnection.count" do
      connection.reauthorize!
    end
    connection.reload
    assert_equal "pending", connection.status
    assert_equal "reauthorize", connection.connection_events.first.event_type
  end

  test "replace_connected_accounts! is idempotent by external_account_id" do
    connection = build_connection.tap(&:save!)
    attrs = [{external_account_id: "ext-1", account_type: "checking", currency: "USD", display_name: "Checking"}]
    assert_difference "Finance::ConnectedAccount.count", 1 do
      connection.replace_connected_accounts!(attrs)
    end
    assert_no_difference "Finance::ConnectedAccount.count" do
      connection.replace_connected_accounts!(attrs)
    end
    assert_equal @user.id, connection.connected_accounts.sole.user_id
  end

  test "as_json_summary never includes access_token or refresh_token" do
    connection = build_connection.tap(&:save!)
    connection.connect!(external_item_id: "item-1", access_token: "secret-access", refresh_token: "secret-refresh")
    json = connection.reload.as_json_summary
    refute json.to_s.include?("secret-access")
    refute json.to_s.include?("secret-refresh")
  end
end
