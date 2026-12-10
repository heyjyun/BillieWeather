# Administrative account creation without the emailed sign-up code.
#
#   bin/rails billie:official_accounts:provision TARGET=development|production   the four official addresses
#   bin/rails billie:accounts:provision TARGET=production EMAIL=… VERIFIED=1      any address, standard user
#   bin/rails billie:accounts:revoke TARGET=production EMAIL=… CONFIRM=<EMAIL>     neutralize one account, keep data
#
# Why a terminal task and not an endpoint: there is no public way around email verification. Public sign-up
# keeps requiring the emailed code. These tasks need shell access to an environment's database credentials, and
# the database's environment marker must match TARGET (environment separation). Nothing else gates them.
#
# Owner policy (2026-11-30): sign-in is single factor. These accounts each need their own password: eight
# decimal digits, or at least eight characters from three character classes. Address-like, common and reused
# passwords are refused.
#
# provision, per address:
# - Missing account: asks for the password twice at a hidden prompt (never in argv, env, files or logs) and
#   creates the user, the default team and the admin membership exactly like sign-up does
#   (services/identity-api/identity_api/accounts.py).
# - Existing account: never re-created, password and data unchanged.
# - The address is recorded as `unverified` in identity.email_verifications, never verified.
#
# single_factor (same TARGET checks): for the four addresses only, sets a new strong password and revokes the
# account's sessions. The password is typed twice at a hidden prompt, or with GENERATE=1 generated and written
# once to a 0600 file outside the repository. It is never printed. Nothing else about the account changes.
#
# Neither task grants Developer Access. That stays the per-environment BILLIE_ADMIN_OWNER_IDS list of
# finance_owner_uid values (User#developer?); since 2026-12-01 no second factor is involved.
require "io/console"

module BillieOfficialAccounts
  ACCOUNTS = {
    "admin@billieweather.com" => "BillieWeather Admin",
    "support@billieweather.com" => "BillieWeather Support",
    "hello@billieweather.com" => "BillieWeather Hello",
    "noreply@billieweather.com" => "BillieWeather No-Reply"
  }.freeze
  TARGETS = %w[development production].freeze

  class Refused < StandardError; end

  COMMON = %w[password passw0rd qwerty letmein welcome admin support hello noreply billie billieweather 123456 abc123].freeze

  module_function

  def strong_password!(email, password, others: [])
    local = email.split("@").first.to_s.downcase
    text = password.to_s
    lowered = text.downcase
    classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].count { |pattern| pattern.match?(text) }
    problem =
      if text.length < 8 then "at least 8 characters"
      elsif classes < 3 && !text.match?(/\A[0-9]{8}\z/) then "at least three of: lowercase, uppercase, digits, symbols"
      elsif lowered.include?(email.downcase) || lowered.include?(local) || lowered.include?("billieweather") then "must not contain the address, its name or the brand"
      elsif COMMON.any? { |word| lowered.delete("^a-z0-9") == word } then "too common"
      elsif others.include?(text) then "must differ from the other official accounts' passwords"
      end
    raise Refused, "the password for #{email} is not strong enough (#{problem}); nothing was changed for it" if problem
    text
  end

  def generate_password(others: [])
    loop do
      candidate = SecureRandom.random_number(100_000_000).to_s.rjust(8, "0")
      return candidate unless others.include?(candidate)
    end
  end

  def set_generated_password!(user, others:)
    20.times do
      candidate = generate_password(others: others)
      return candidate if user.update(password: candidate, password_confirmation: candidate)
      unless user.errors.size == 1 && user.errors.of_kind?(:password, :pwned_password)
        raise ActiveRecord::RecordInvalid.new(user)
      end
    end
    raise Refused, "unable to generate a password that passes the breach check for #{user.email}"
  end

  def database_target
    ActiveRecord::Base.connection.select_value("SELECT environment FROM billie_release.target LIMIT 1")
  rescue ActiveRecord::StatementInvalid
    nil
  end

  # Environment separation only: the database's own marker must name TARGET. No terminal, approval reference or
  # typed confirmation is required (owner policy 2026-12-01, docs/operations/AUTHORIZED_OPERATIONS.md).
  def check!(target)
    raise Refused, "TARGET must be one of #{TARGETS.join(", ")}" unless TARGETS.include?(target)
    actual = database_target
    raise Refused, "the database says it is #{actual.inspect}, not #{target.inspect}; nothing was changed" unless actual == target
  end

  def secrets_path(target, kind, home: Dir.home, now: Time.now.utc)
    dir = File.join(home, ".billieweather-release", "official-accounts")
    FileUtils.mkdir_p(dir, mode: 0o700)
    File.chmod(0o700, dir)
    File.join(dir, "#{target}-#{now.strftime("%Y%m%dT%H%M%SZ")}-#{kind}.txt")
  end

  def ask_password(email, prompt, others: [])
    first = prompt.call("Password for #{email}: ")
    second = prompt.call("Repeat the password for #{email}: ")
    raise Refused, "the two passwords for #{email} differ; nothing was changed for it" unless first == second
    strong_password!(email, first, others: others)
  end

  def record_unverified(user)
    connection = ActiveRecord::Base.connection
    return false unless connection.select_value("SELECT to_regclass('identity.email_verifications')::text")
    connection.exec_query(
      "INSERT INTO identity.email_verifications (user_id, email, status) VALUES ($1, $2, 'unverified') ON CONFLICT DO NOTHING",
      "official account email status", [user.id, user.email]
    )
    true
  end

  def create_account(email, nickname, password)
    user = User.new(email: email, password: password, password_confirmation: password, nickname: nickname,
      usage_region: "US", locale: "en")
    user.save!
    team = user.teams.create!(name: I18n.t("teams.new.default_team_name", locale: :en))
    user.memberships.find_by!(team: team).update!(user_email: email, role_ids: [Role.admin.id])
    user.update!(current_team: team)
    user
  end

  # Returns [[email, status], ...]. Existing accounts are never changed.
  def provision(target, prompt:, out: $stdout)
    chosen = []
    ACCOUNTS.map do |email, nickname|
      status = ActiveRecord::Base.transaction do
        user = User.find_by(email: email)
        if user
          record_unverified(user)
          "exists (unchanged)"
        else
          password = ask_password(email, prompt, others: chosen)
          chosen << password
          record_unverified(create_account(email, nickname, password))
          "created (single-factor)"
        end
      end
      out.puts "#{email}: #{status}"
      [email, status]
    end
  end

  # One standard account for any address, through the User model (Devise hashing, length and breach checks) and the
  # same default team + membership sign-up creates. An existing address is never changed. With verified: true the
  # address is recorded verified (method "email_code": the identity schema's CHECK allows only email_code/google,
  # so administrator provisioning reuses the email method; the audit line printed by the task says it was admin).
  def provision_account(email, password, verified:, nickname: nil, locale: "en")
    email = email.to_s.strip.downcase
    raise Refused, "EMAIL is not a valid address" unless email.match?(URI::MailTo::EMAIL_REGEXP)
    ActiveRecord::Base.transaction do
      raise Refused, "#{email} already has an account; nothing was changed" if User.where("lower(email) = ?", email).exists?
      # The model requires a region on create; the user picks theirs on first sign-in, as after sign-up
      # (Identity creates usage_region NULL + usage_region_pending, services/identity-api/identity_api/accounts.py).
      user = User.new(email: email, password: password, password_confirmation: password, nickname: nickname.presence || email.split("@").first,
        locale: locale, usage_region: "US")
      user.save!
      User.where(id: user.id).update_all(usage_region: nil, usage_region_pending: true)
      user.reload
      team = user.teams.create!(name: I18n.t("teams.new.default_team_name", locale: :en))
      user.memberships.find_by!(team: team).update!(user_email: email, role_ids: [Role.admin.id])
      user.update!(current_team: team)
      status = "unverified"
      if ActiveRecord::Base.connection.select_value("SELECT to_regclass('identity.email_verifications')::text")
        if verified
          ActiveRecord::Base.connection.exec_query(
            "INSERT INTO identity.email_verifications (user_id, email, status, method, verified_at) VALUES ($1, $2, 'verified', 'email_code', now())",
            "admin account email status", [user.id, email]
          )
          status = "verified (administrator)"
        else
          record_unverified(user)
        end
      end
      {user_id: user.id, owner_id: user.finance_owner_uid.to_s, team_id: team.id, email: email, email_status: status,
       provisioned_by: "billie:accounts:provision", at: Time.now.utc.iso8601}
    end
  end

  # Owner-controlled revocation of one account (docs/operations/PRIVATE_BETA_TRIAL_ACCOUNTS.md section 4): an unknown
  # random password, Google unlinked, every web/app session, remember-me cookie, capture token and OAuth token
  # revoked. The account row and all financial data stay. Idempotent: running it again rotates the unknown password
  # and revokes nothing new. Returns ids and counts only (no address, no secret).
  def revoke_account(email, confirm:)
    email = email.to_s.strip.downcase
    raise Refused, "CONFIRM must repeat EMAIL exactly; nothing was changed" unless confirm.to_s.strip.downcase == email && email.present?
    user = User.where("lower(email) = ?", email).first
    raise Refused, "no account has that address; nothing was changed" unless user
    raise Refused, "administrator, demo and app-agent accounts are not revoked with this task; nothing was changed" if user.developer? || user.demo? || user.platform_agent_of_id
    ActiveRecord::Base.transaction do
      secret = SecureRandom.base58(40) + "aA1!"
      # Counted first: the password change below revokes sessions, capture tokens and OAuth tokens
      # (UserSession.revoke_all!), so the update_all lines afterwards are only a safety net.
      capture = Finance::CaptureToken.where(user_id: user.id).active.count
      oauth = defined?(Doorkeeper::AccessToken) ? Doorkeeper::AccessToken.where(resource_owner_id: user.id, revoked_at: nil).count : 0
      user.update_columns(google_uid: nil) if user.google_uid.present?
      user.update!(password: secret, password_confirmation: secret) # also revokes sessions (password_changed)
      sessions = UserSession.revoke_all!(user, reason: "signed_out_elsewhere")
      Finance::CaptureToken.where(user_id: user.id).active.update_all(revoked_at: Time.current)
      Doorkeeper::AccessToken.where(resource_owner_id: user.id, revoked_at: nil).update_all(revoked_at: Time.current) if defined?(Doorkeeper::AccessToken)
      {user_id: user.id, revoked: true, sessions_ended: sessions, capture_tokens_revoked: capture, oauth_tokens_revoked: oauth}
    end
  end

  # The hand-delivery sign-up link of an existing invitation (mail is suspended, so none was sent). Owner shell only.
  # Refuses an invitation that could not admit a new account while registration is closed, so no dead link is handed out.
  def invitation_link(email, base_url: ENV["BASE_URL"].to_s)
    email = email.to_s.strip.downcase
    invitations = Invitation.where("lower(email) = ?", email).order(:created_at).to_a
    raise Refused, "no invitation exists for that address" if invitations.empty?
    invitation = invitations.rfind { |candidate| PublicRegistration.open? || PublicRegistration.admits_new_account?(candidate) }
    raise Refused, "no administrator-issued, unexpired invitation exists for that address (max age #{PublicRegistration::INVITATION_MAX_AGE.inspect}); issue one from an administrator account" unless invitation
    raise Refused, "BASE_URL is not set" if base_url.blank?
    {invitation_id: invitation.id, team_id: invitation.team_id,
     url: "#{base_url.chomp("/")}/users/sign_up?invitation_uuid=#{invitation.uuid}",
     expires_at: (invitation.created_at + PublicRegistration::INVITATION_MAX_AGE).utc.iso8601}
  end

  # Sets a new strong password and revokes the sessions of each existing official account. Returns
  # [report, path of the generated-passwords file or nil]. A generated password is written and flushed to the
  # file inside that account's transaction, so a failed write rolls the change back instead of leaving an
  # account whose password nobody holds.
  def single_factor(target, prompt:, generate: false, out: $stdout, home: Dir.home)
    file = nil
    path = nil
    chosen = []
    report = ACCOUNTS.keys.map do |email|
      status = ActiveRecord::Base.transaction do
        user = User.find_by(email: email)
        next "missing (run provision)" unless user
        password = if generate
          set_generated_password!(user, others: chosen)
        else
          typed = ask_password(email, prompt, others: chosen)
          user.update!(password: typed, password_confirmation: typed)
          typed
        end
        chosen << password
        UserSession.revoke_all!(user, reason: "signed_out_elsewhere") # existing reasons only (UserSession::REASONS)
        if generate
          unless file
            path = secrets_path(target, "passwords", home: home)
            file = File.open(path, File::WRONLY | File::CREAT | File::EXCL, 0o600)
            file.puts "# BillieWeather #{target} official accounts: store each password in a password manager, then delete this file."
          end
          file.puts "#{email} #{password}"
          file.flush
          file.fsync
        end
        "single-factor, new password set, sessions revoked"
      end
      out.puts "#{email}: #{status}"
      [email, status]
    end
    out.puts "New passwords: #{path} (mode 0600, not printed)." if path
    [report, path]
  ensure
    file&.close
  end
end

namespace :billie do
  namespace :official_accounts do
    prompt = ->(label) { $stdin.tty? ? IO.console.getpass(label) : abort("Passwords are typed at a terminal (or use GENERATE=1 with single_factor).") }

    desc "Create the four official accounts (if missing), single-factor with strong passwords. TARGET=development|production"
    task provision: :environment do
      BillieOfficialAccounts.check!(ENV["TARGET"].to_s)
      BillieOfficialAccounts.provision(ENV["TARGET"].to_s, prompt: prompt)
    rescue BillieOfficialAccounts::Refused => error
      abort "Refused: #{error.message}"
    end

    desc "Set strong passwords for the official accounts and revoke their sessions. TARGET=… [GENERATE=1]"
    task single_factor: :environment do
      target = ENV["TARGET"].to_s
      BillieOfficialAccounts.check!(target)
      BillieOfficialAccounts.single_factor(target, prompt: prompt, generate: ENV["GENERATE"] == "1")
    rescue BillieOfficialAccounts::Refused => error
      abort "Refused: #{error.message}"
    end
  end

  namespace :accounts do
    # Any address, standard user (admin only of their own new team, exactly like sign-up; never Developer Access).
    # The password comes from a hidden prompt, or from BILLIE_ACCOUNT_PASSWORD_FILE (read, never printed); it is
    # never taken from argv. VERIFIED=1 records the address as verified by an administrator.
    desc "Create one standard account. TARGET=development|production EMAIL=… [VERIFIED=1] [NICKNAME=…] [LOCALE=en] [BILLIE_ACCOUNT_PASSWORD_FILE=path]"
    task provision: :environment do
      target = ENV["TARGET"].to_s
      BillieOfficialAccounts.check!(target)
      password = if (path = ENV["BILLIE_ACCOUNT_PASSWORD_FILE"].presence)
        File.read(path).chomp
      elsif $stdin.tty?
        first = IO.console.getpass("Password for #{ENV["EMAIL"]}: ")
        second = IO.console.getpass("Repeat the password: ")
        abort "Refused: the two passwords differ" unless first == second
        first
      else
        abort "Refused: give the password at a terminal or with BILLIE_ACCOUNT_PASSWORD_FILE"
      end
      result = BillieOfficialAccounts.provision_account(ENV["EMAIL"].to_s, password,
        verified: ENV["VERIFIED"] == "1", nickname: ENV["NICKNAME"].presence, locale: ENV["LOCALE"].presence || "en")
      puts result.except(:password).to_json
    rescue BillieOfficialAccounts::Refused, ActiveRecord::RecordInvalid => error
      abort "Refused: #{error.message}"
    end

    desc "Print the sign-up link of an administrator-issued invitation. TARGET=development|production EMAIL=<invited address>"
    task invitation_link: :environment do
      BillieOfficialAccounts.check!(ENV["TARGET"].to_s)
      puts BillieOfficialAccounts.invitation_link(ENV["EMAIL"].to_s).to_json
    rescue BillieOfficialAccounts::Refused => error
      abort "Refused: #{error.message}"
    end

    # Neutralizes one account without deleting anything. Same target check as provision, plus CONFIRM=<email>.
    desc "Revoke one account's access, keeping its data. TARGET=development|production EMAIL=… CONFIRM=<same email>"
    task revoke: :environment do
      BillieOfficialAccounts.check!(ENV["TARGET"].to_s)
      puts BillieOfficialAccounts.revoke_account(ENV["EMAIL"].to_s, confirm: ENV["CONFIRM"].to_s).to_json
    rescue BillieOfficialAccounts::Refused, ActiveRecord::RecordInvalid => error
      abort "Refused: #{error.message}"
    end
  end
end
