require "test_helper"
require "rake"
require_relative "../support/billie_method_stub"

# Official accounts are single-factor with strong, distinct passwords (owner policy 2026-11-30). Passwords here are
# synthetic test values.
class BillieOfficialAccountsTaskTest < ActiveSupport::TestCase
  include BillieMethodStub

  Rails.application.load_tasks unless Rake::Task.task_defined?("billie:official_accounts:single_factor")

  STRONG = {
    "admin@billieweather.com" => "Granite-Lake-74-Orbit",
    "support@billieweather.com" => "Copper-Field-31-Meadow",
    "hello@billieweather.com" => "Silver-Brook-58-Lantern",
    "noreply@billieweather.com" => "Amber-Ridge-26-Harbor"
  }.freeze

  setup do
    @home = Dir.mktmpdir("official-accounts")
    @out = StringIO.new
    @asked = []
    @prompt = ->(label) {
      @asked << label
      STRONG.fetch(label[/for (\S+?):/, 1])
    }
  end

  teardown { FileUtils.remove_entry(@home) }

  def with_target(value, &block)
    stub_method(BillieOfficialAccounts, :database_target, value, &block)
  end

  def provision
    with_target("development") { BillieOfficialAccounts.provision("development", prompt: @prompt, out: @out) }
  end

  test "refuses only when the database marker names another environment or none" do
    with_target("development") do
      error = assert_raises(BillieOfficialAccounts::Refused) { BillieOfficialAccounts.check!("production") }
      assert_match "not \"production\"", error.message
    end
    with_target(nil) { assert_raises(BillieOfficialAccounts::Refused) { BillieOfficialAccounts.check!("development") } }
    with_target("production") { assert_nil BillieOfficialAccounts.check!("production") }
  end

  test "provision_account creates a standard verified account with its own empty team, and never touches an existing one" do
    result = BillieOfficialAccounts.provision_account(" New.Person@Example.com ", "Quiet-Harbor-62-Willow", verified: true)
    user = User.find(result[:user_id])
    assert_equal "new.person@example.com", user.email
    assert user.valid_password?("Quiet-Harbor-62-Willow")
    assert_nil user.usage_region
    assert user.usage_region_pending?
    assert_not user.developer?
    assert_equal [user.current_team], user.teams.to_a
    assert_equal [Role.admin.id], user.memberships.sole.role_ids
    assert_equal [user.id], user.current_team.memberships.pluck(:user_id)
    if ActiveRecord::Base.connection.select_value("SELECT to_regclass('identity.email_verifications')::text")
      assert_equal "verified (administrator)", result[:email_status]
    end
    assert_raises(BillieOfficialAccounts::Refused) do
      BillieOfficialAccounts.provision_account("new.person@example.com", "Other-Stone-19-Maple", verified: true)
    end
    assert user.reload.valid_password?("Quiet-Harbor-62-Willow")
    assert_raises(ActiveRecord::RecordInvalid) { BillieOfficialAccounts.provision_account("short@example.com", "abc", verified: false) }
    assert_not User.exists?(email: "short@example.com")
  end

  test "creates the four accounts single-factor with their own passwords, admin of their own team" do
    report = provision
    assert_equal BillieOfficialAccounts::ACCOUNTS.keys, report.map(&:first)
    assert report.all? { |_, status| status == "created (single-factor)" }
    BillieOfficialAccounts::ACCOUNTS.each do |email, nickname|
      user = User.find_by!(email: email)
      assert_equal nickname, user.nickname
      assert user.valid_password?(STRONG.fetch(email))
      assert user.memberships.sole.admin?
      refute user.developer?, "no Developer Access by name"
    end
    refute_match(/Granite|Copper|Silver|Amber/, @out.string, "passwords are never printed")
  end

  test "existing accounts are left unchanged by provision" do
    user = create(:onboarded_user, email: "admin@billieweather.com", password: "Previous-Strong-91-Pass", password_confirmation: "Previous-Strong-91-Pass")
    status = provision.to_h.fetch("admin@billieweather.com")
    assert_equal "exists (unchanged)", status
    assert user.reload.valid_password?("Previous-Strong-91-Pass")
    refute_includes @asked, "Password for admin@billieweather.com: "
  end

  test "weak, address-like, common or reused passwords are refused" do
    {"shrt-1A" => "8", "alllowercaseletters" => "three", "Admin-Is-Not-Ok-2026" => "address", "BillieWeather-2026-ok!" => "brand",
     "admin@billieweather.com" => "three|address", "Admin@billieweather.com1" => "address"}.each do |password, reason|
      error = assert_raises(BillieOfficialAccounts::Refused) { BillieOfficialAccounts.strong_password!("admin@billieweather.com", password) }
      assert_match(/#{reason}/i, error.message)
      refute_includes error.message, password, "the refused password is not echoed" unless password.include?("@")
    end
    assert_raises(BillieOfficialAccounts::Refused) do
      BillieOfficialAccounts.strong_password!("hello@billieweather.com", STRONG["admin@billieweather.com"], others: [STRONG["admin@billieweather.com"]])
    end
    assert_equal STRONG["hello@billieweather.com"], BillieOfficialAccounts.strong_password!("hello@billieweather.com", STRONG["hello@billieweather.com"])
  end

  test "single_factor sets generated strong passwords once in a private file and revokes sessions" do
    users = BillieOfficialAccounts::ACCOUNTS.keys.map do |email|
      create(:onboarded_user, email: email, password: email, password_confirmation: email)
    end
    candidates = %w[84729615 72916483 39184726 68241973]
    clean_breach_result = Struct.new(:pwned_count).new(0)
    report, path = stub_method(Pwned::Password, :new, clean_breach_result) do
      stub_method(BillieOfficialAccounts, :generate_password, ->(others:) { candidates.fetch(others.length) }) do
        with_target("development") do
          BillieOfficialAccounts.single_factor("development", prompt: ->(_) { flunk "no prompt with GENERATE" }, generate: true, out: @out, home: @home)
        end
      end
    end
    assert report.all? { |_, status| status.start_with?("single-factor") }
    assert_equal 0o600, File.stat(path).mode & 0o777
    lines = File.readlines(path).grep(/@billieweather\.com /).to_h { |line| line.split(" ", 2).map(&:strip) }
    assert_equal BillieOfficialAccounts::ACCOUNTS.keys.sort, lines.keys.sort
    assert_equal lines.values.uniq.size, 4
    users.each do |user|
      user.reload
      assert_match(/\A[0-9]{8}\z/, lines.fetch(user.email))
      refute user.valid_password?(user.email), "the password equal to the address is gone"
      assert user.valid_password?(lines.fetch(user.email))
      BillieOfficialAccounts.strong_password!(user.email, lines.fetch(user.email))
    end
    lines.each_value { |password| refute_includes @out.string, password }
  end

  test "generated passwords replace a candidate rejected by the breach check" do
    user = create(:user)
    candidates = %w[12345678 84729615]
    stub_method(BillieOfficialAccounts, :generate_password, ->(others:) { candidates.shift }) do
      stub_method(user, :password_pwned?, ->(password) { password == "12345678" }) do
        assert_equal "84729615", BillieOfficialAccounts.set_generated_password!(user, others: [])
      end
    end
    assert user.reload.valid_password?("84729615")
  end

  test "single_factor with typed passwords refuses a weak one and leaves that account unchanged" do
    user = create(:onboarded_user, email: "support@billieweather.com", password: "Old-Strong-Value-55-x", password_confirmation: "Old-Strong-Value-55-x")
    weak = ->(_) { "support-password" }
    with_target("development") do
      assert_raises(BillieOfficialAccounts::Refused) { BillieOfficialAccounts.single_factor("development", prompt: weak, out: @out, home: @home) }
    end
    user.reload
    assert user.valid_password?("Old-Strong-Value-55-x"), "nothing changed for the refused account"
  end

  test "both tasks are defined" do
    assert Rake::Task.task_defined?("billie:official_accounts:provision")
    assert Rake::Task.task_defined?("billie:official_accounts:single_factor")
  end

  test "revoke_account neutralizes access, keeps data, prints ids only and is idempotent" do
    user = create(:onboarded_user, email: "trial@example.com", google_uid: "g-sub-1")
    old_digest = user.encrypted_password
    _record, _token = Finance::CaptureToken.issue!(user: user, name: "phone")
    result = BillieOfficialAccounts.revoke_account("Trial@Example.com", confirm: "trial@example.com")
    assert_equal [:capture_tokens_revoked, :oauth_tokens_revoked, :revoked, :sessions_ended, :user_id], result.keys.sort
    assert_equal 1, result[:capture_tokens_revoked]
    assert_not_includes result.to_json, "trial@example.com"
    user.reload
    assert_nil user.google_uid
    assert_not_equal old_digest, user.encrypted_password
    assert_equal 0, Finance::CaptureToken.where(user_id: user.id).active.count
    assert User.exists?(user.id)
    digest = user.encrypted_password
    again = BillieOfficialAccounts.revoke_account("trial@example.com", confirm: "trial@example.com")
    assert_equal 0, again[:capture_tokens_revoked]
    assert_not_equal digest, user.reload.encrypted_password
  end

  test "revoke_account refuses a missing confirmation, unknown address, administrators and demos" do
    user = create(:onboarded_user, email: "trial@example.com")
    assert_raises(BillieOfficialAccounts::Refused) { BillieOfficialAccounts.revoke_account("trial@example.com", confirm: "other@example.com") }
    assert_raises(BillieOfficialAccounts::Refused) { BillieOfficialAccounts.revoke_account("trial@example.com", confirm: "") }
    assert_raises(BillieOfficialAccounts::Refused) { BillieOfficialAccounts.revoke_account("nobody@example.com", confirm: "nobody@example.com") }
    previous = ENV["BILLIE_ADMIN_OWNER_IDS"]
    ENV["BILLIE_ADMIN_OWNER_IDS"] = user.finance_owner_uid
    assert_raises(BillieOfficialAccounts::Refused) { BillieOfficialAccounts.revoke_account("trial@example.com", confirm: "trial@example.com") }
  ensure
    previous.nil? ? ENV.delete("BILLIE_ADMIN_OWNER_IDS") : ENV["BILLIE_ADMIN_OWNER_IDS"] = previous
  end

  test "the revoke task is guarded by the target check" do
    Rails.application.load_tasks unless Rake::Task.task_defined?("billie:accounts:revoke")
    task = Rake::Task["billie:accounts:revoke"]
    previous = ENV.values_at("TARGET", "EMAIL", "CONFIRM")
    ENV["TARGET"] = "production"
    ENV["EMAIL"] = ENV["CONFIRM"] = "trial@example.com"
    with_target("development") do
      assert_raises(SystemExit) {
        capture_io {
          task.reenable
          task.invoke
        }
      }
    end
  ensure
    %w[TARGET EMAIL CONFIRM].zip(previous).each { |k, v| v.nil? ? ENV.delete(k) : ENV[k] = v }
  end
end
