require "test_helper"
require "rake"
require_relative "../support/billie_method_stub"

class BillieOfficialAccountsTaskTest < ActiveSupport::TestCase
  include BillieMethodStub

  Rails.application.load_tasks unless defined?(BillieOfficialAccounts)

  FakeIO = Struct.new(:tty) do
    def tty? = tty
  end

  setup do
    @home = Dir.mktmpdir("official-accounts")
    @out = StringIO.new
    @asked = []
    @prompt = ->(label) {
      @asked << label
      "Test-#{label[/for (\S+?):/, 1]}-x9Q!"
    }
  end

  teardown { FileUtils.remove_entry(@home) }

  def with_target(value, &block)
    stub_method(BillieOfficialAccounts, :database_target, value, &block)
  end

  def provision
    with_target("development") { BillieOfficialAccounts.provision("development", prompt: @prompt, out: @out, home: @home) }
  end

  test "refuses when the database marker names another environment or none" do
    with_target("development") do
      error = assert_raises(BillieOfficialAccounts::Refused) { BillieOfficialAccounts.check!("production", io: FakeIO.new(true), approval: "ref") }
      assert_match "not \"production\"", error.message
    end
    with_target(nil) do
      assert_raises(BillieOfficialAccounts::Refused) { BillieOfficialAccounts.check!("development") }
    end
    assert_raises(BillieOfficialAccounts::Refused) { BillieOfficialAccounts.check!("staging") }
  end

  test "production needs an owner terminal and an approval reference" do
    with_target("production") do
      assert_match "terminal", assert_raises(BillieOfficialAccounts::Refused) {
        BillieOfficialAccounts.check!("production", io: FakeIO.new(false), approval: "ref")
      }.message
      assert_match "BILLIE_RELEASE_APPROVAL", assert_raises(BillieOfficialAccounts::Refused) {
        BillieOfficialAccounts.check!("production", io: FakeIO.new(true), approval: " ")
      }.message
      assert_nil BillieOfficialAccounts.check!("production", io: FakeIO.new(true), approval: "owner ref")
    end
  end

  test "refuses when two-factor sign-in is unavailable" do
    with_target("development") do
      stub_method(BillieOfficialAccounts, :two_factor_authentication_enabled?, false) do
        assert_match "two-factor", assert_raises(BillieOfficialAccounts::Refused) { BillieOfficialAccounts.check!("development") }.message
      end
    end
  end

  test "creates the four accounts like sign-up, requires two-factor, and keeps secrets out of the output" do
    report, path = provision

    assert_equal BillieOfficialAccounts::ACCOUNTS.keys, report.map(&:first)
    assert report.all? { |_, status| status == "created, two-factor required" }
    BillieOfficialAccounts::ACCOUNTS.each do |email, nickname|
      user = User.find_by!(email: email)
      assert user.valid_password?("Test-#{email}-x9Q!")
      assert_equal nickname, user.nickname
      assert user.otp_required_for_login
      assert user.otp_secret.present?
      assert_not user.developer?, "provisioning grants no Developer Access"
      assert_equal 1, user.teams.count
      assert_equal [Role.admin.id], user.memberships.sole.role_ids
      assert_equal user.teams.sole, user.current_team
    end
    assert_equal 8, @asked.size, "each password is asked twice"

    assert_equal "600", format("%o", File.stat(path).mode & 0o777)
    assert_equal "700", format("%o", File.stat(File.dirname(path)).mode & 0o777)
    secrets = File.read(path)
    assert_equal 4, secrets.scan(/^otpauth:\/\/totp\//).size
    assert_no_match(/otpauth|backup codes|Test-/, @out.string)
    assert_no_match(/Test-/, secrets, "passwords are never written")
  end

  test "never re-creates or changes an existing account, and leaves an enrolled one alone" do
    existing = FactoryBot.create(:user, email: "admin@billieweather.com", password: "Existing-pass-71!", password_confirmation: "Existing-pass-71!")
    digest = existing.encrypted_password
    enrolled = FactoryBot.create(:two_factor_user, email: "support@billieweather.com")
    secret = enrolled.otp_secret
    token, _expires_at = ClientApi::SessionToken.issue(existing)
    assert_equal existing, ClientApi::SessionToken.authenticate(token)

    report, path = provision

    assert_equal "exists, two-factor now required (password and data unchanged)", report.to_h["admin@billieweather.com"]
    assert_equal "exists, two-factor already required (unchanged)", report.to_h["support@billieweather.com"]
    assert_equal digest, existing.reload.encrypted_password
    assert existing.otp_required_for_login
    assert_equal secret, enrolled.reload.otp_secret
    assert_equal 1, User.where(email: "admin@billieweather.com").count
    assert_equal 4, @asked.size, "only the two missing accounts are asked for a password"
    assert_no_match(/support@billieweather\.com/, File.read(path))
    assert_nil ClientApi::SessionToken.authenticate(token), "enrolling revokes the sessions a password alone opened"
  end

  test "mismatched passwords create nothing for that address" do
    calls = 0
    prompt = ->(_label) { (calls += 1).odd? ? "First-pass-28!" : "Other-pass-28!" }
    error = with_target("development") do
      assert_raises(BillieOfficialAccounts::Refused) { BillieOfficialAccounts.provision("development", prompt: prompt, out: @out, home: @home) }
    end
    assert_match "differ", error.message
    assert_not User.exists?(email: "admin@billieweather.com")
  end

  test "the password policy still applies" do
    prompt = ->(_label) { "short" }
    with_target("development") do
      assert_raises(ActiveRecord::RecordInvalid) { BillieOfficialAccounts.provision("development", prompt: prompt, out: @out, home: @home) }
    end
    assert_not User.exists?(email: "admin@billieweather.com")
  end

  test "an unreadable two-factor secret is re-enrolled in Development and refused in Production" do
    user = FactoryBot.create(:two_factor_user, email: "hello@billieweather.com")
    digest = user.encrypted_password
    foreign = ActiveRecord::Encryption::Encryptor.new.encrypt("JBSWY3DPEHPK3PXP", key_provider: ActiveRecord::Encryption::DerivedSecretKeyProvider.new("other-keys"))
    # Raw SQL: update_all would pass the value through the encrypted type and encrypt it again.
    ActiveRecord::Base.connection.exec_update("UPDATE users SET otp_secret = $1 WHERE id = $2", "foreign secret", [foreign, user.id])
    assert_raises(ActiveRecord::Encryption::Errors::Decryption) { User.find(user.id).otp_secret }

    with_target("production") do
      assert_match "cannot be decrypted", assert_raises(BillieOfficialAccounts::Refused) {
        BillieOfficialAccounts.provision("production", prompt: @prompt, out: @out, home: @home)
      }.message
    end

    report, path = provision
    assert_equal "exists, unreadable two-factor secret replaced (password and data unchanged)", report.to_h["hello@billieweather.com"]
    user.reload
    assert user.otp_secret.present?
    assert user.otp_required_for_login
    assert_equal digest, user.encrypted_password
    assert_match "hello@billieweather.com", File.read(path)
  end
end
