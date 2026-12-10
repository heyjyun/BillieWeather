require "test_helper"

# bin/rails billie:platform_oauth:revoke (owner decision O1): a report by default, revocation only when confirmed.
class PlatformOauthRevocationTest < ActionDispatch::IntegrationTest
  setup do
    @previous = ENV["BILLIE_PLATFORM_OAUTH"]
    # On, so that "stops authenticating" below is the revocation and not the 404 gate.
    ENV["BILLIE_PLATFORM_OAUTH"] = "enabled"
    @user = create(:onboarded_user)
    @team = @user.current_team
    @application = create(:platform_application, team: @team) # with its agent user and default token
    @default_token = @application.access_tokens.first
    @user_token = token(resource_owner_id: @user.id)
    @expired_token = token(resource_owner_id: @user.id, expires_in: 60, created_at: 2.hours.ago)
    @revoked_token = token(resource_owner_id: @user.id, revoked_at: Time.utc(2026, 1, 1))
    @grant = Doorkeeper.config.access_grant_model.create!(resource_owner_id: @user.id, application: @application,
      expires_in: 600, redirect_uri: "https://client.example/callback", scopes: "read")
    @other_application = create(:platform_application, team: create(:onboarded_user).current_team)
  end

  teardown { @previous.nil? ? ENV.delete("BILLIE_PLATFORM_OAUTH") : ENV["BILLIE_PLATFORM_OAUTH"] = @previous }

  def token(**attributes)
    Platform::AccessToken.create!(application: @application, token: SecureRandom.hex, scopes: "read write delete", **attributes)
  end

  def run_task(env = {})
    out = StringIO.new
    [PlatformOauthRevocation.run(env: env, out: out), out.string]
  end

  def api_status(access_token)
    get "/api/v1/teams", headers: {"Authorization" => "Bearer #{access_token.token}"}
    response.status
  end

  def snapshot
    [Platform::AccessToken, Doorkeeper.config.access_grant_model, Platform::Application, User, Membership].map do |model|
      model.order(:id).map(&:attributes)
    end
  end

  test "the default is a report that changes nothing" do
    before = snapshot
    ok, output = run_task
    assert ok
    assert_equal before, snapshot
    assert_match(/\APlatform OAuth credentials: 2 application\(s\); access tokens live 3, expired 1, revoked 1; access grants live 1, expired 0, revoked 0; API agent users 2, agent memberships 2$/, output)
    assert_includes output, "  application #{@application.id} (team #{@team.id}, #{@application.name.inspect}"
    assert_match(/application #{@application.id} .*: tokens live 2, expired 1, revoked 1; grants live 1, expired 0, revoked 0; agent users 1, agent memberships 1$/, output)
    assert_match(/application #{@other_application.id} .*: tokens live 1, expired 0, revoked 0; grants live 0, expired 0, revoked 0/, output)
    assert_match(/^DRY RUN: nothing was changed\. .*CONFIRM=revoke\.$/, output)
    assert_equal 200, api_status(@user_token), "still live"
  end

  test "no token, grant or application secret is printed" do
    outputs = [run_task.last, run_task({"CONFIRM" => "revoke"}).last]
    secrets = Platform::AccessToken.pluck(:token) + [@grant.token] + Platform::Application.pluck(:secret, :uid).flatten
    secrets.each { |secret| outputs.each { |output| assert_not_includes output, secret } }
  end

  test "a wrong confirmation is refused and changes nothing" do
    before = snapshot
    ok, output = run_task({"CONFIRM" => "yes"})
    assert_not ok
    assert_match(/^REFUSED: CONFIRM=revoke is required to revoke; nothing was changed$/, output)
    assert_equal before, snapshot
  end

  # BILLIE_RELEASE_APPROVAL is an audit label, not a gate (docs/operations/AUTHORIZED_OPERATIONS.md): it alone
  # never leaves the dry run, and when given with CONFIRM=revoke it is recorded.
  test "the audit label is recorded when given and never replaces the confirmation" do
    before = snapshot
    ok, output = run_task({"BILLIE_RELEASE_APPROVAL" => "owner-2026-12-10"})
    assert ok
    assert_match(/^DRY RUN: nothing was changed/, output)
    assert_equal before, snapshot

    ok, output = run_task({"CONFIRM" => "revoke", "BILLIE_RELEASE_APPROVAL" => "owner-2026-12-10"})
    assert ok
    assert_match(/^REVOKED: access tokens 4, access grants 1 \(audit label owner-2026-12-10\) at /, output)
  end

  test "confirmed revocation stops every token and grant, keeps every row, and leaves earlier revocations as they were" do
    assert_equal 200, api_status(@user_token)
    assert_equal 200, api_status(@default_token), "the application's own never-expiring token"
    rows = [Platform::AccessToken.count, Doorkeeper.config.access_grant_model.count, Platform::Application.count, User.count, Membership.count]

    ok, output = run_task({"CONFIRM" => "revoke"})
    assert ok
    assert_match(/^REVOKED: access tokens 4, access grants 1 at .*Rows are kept; nothing was deleted\.$/, output)
    assert_match(/^After: 2 application\(s\); access tokens live 0, expired 0, revoked 5; access grants live 0, expired 0, revoked 1; /, output)

    assert_equal rows, [Platform::AccessToken.count, Doorkeeper.config.access_grant_model.count, Platform::Application.count, User.count, Membership.count]
    assert_equal 401, api_status(@user_token)
    assert_equal 401, api_status(@default_token)
    assert_equal 401, api_status(@other_application.access_tokens.first)
    assert @expired_token.reload.revoked?
    assert @grant.reload.revoked?
    assert_equal Time.utc(2026, 1, 1), @revoked_token.reload.revoked_at
    post "/oauth/token", params: {grant_type: "authorization_code", code: @grant.token, client_id: @application.uid,
                                  client_secret: @application.secret, redirect_uri: @grant.redirect_uri}
    assert_response :bad_request
    assert_equal "invalid_grant", response.parsed_body["error"]
  end

  test "running it again revokes nothing more and moves no timestamp" do
    assert run_task({"CONFIRM" => "revoke"}).first
    before = snapshot
    travel 1.hour do
      ok, output = run_task({"CONFIRM" => "revoke"})
      assert ok
      assert_match(/^REVOKED: access tokens 0, access grants 0 at /, output)
    end
    assert_equal before, snapshot
  end

  test "the rake task is the same procedure and is a dry run by default" do
    Rails.application.load_tasks unless Rake::Task.task_defined?("billie:platform_oauth:revoke")
    before = snapshot
    previous = ENV.delete("CONFIRM")
    output, = capture_io { Rake::Task["billie:platform_oauth:revoke"].tap(&:reenable).invoke }
    assert_match(/^DRY RUN: nothing was changed/, output)
    assert_equal before, snapshot
  ensure
    ENV["CONFIRM"] = previous if previous
  end
end
