# Owner-only initialization of the four official BillieWeather accounts, without the emailed sign-up code.
#
#   bin/rails billie:official_accounts:provision TARGET=development
#   BILLIE_RELEASE_APPROVAL="<owner ref>" bin/rails billie:official_accounts:provision TARGET=production
#
# Why a terminal task and not an endpoint: there is no public way around email verification. Public sign-up
# keeps requiring the emailed code. This task only knows the four fixed addresses below. It needs shell
# access to an environment's database credentials. For Production it needs an interactive terminal, an
# approval reference, and the word "production" typed back.
#
# What it does, per address:
# - Missing account: asks for the password twice at a hidden prompt (never in argv, env, files or logs). It
#   creates the user, the default team and the admin membership exactly like sign-up does
#   (services/identity-api/identity_api/accounts.py). Model validations (length, Have I Been Pwned where
#   enabled) apply unchanged.
# - Existing account: it never re-creates the account, never changes its password and never touches its data.
# - Every account ends with two-factor sign-in required. Owner-chosen passwords may be predictable, so a
#   password alone must never be enough. Enrolling revokes the account's existing sessions. The TOTP
#   provisioning URI and backup codes are written once to a 0600 file outside the repository, for the owner
#   to import into an authenticator and then delete. They are never printed.
# - The address is recorded as `unverified` in identity.email_verifications. It is never marked verified,
#   because nobody proved they own the mailbox.
# - Grants no Developer Access. That stays the per-environment BILLIE_ADMIN_OWNER_IDS list.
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

  module_function

  def database_target
    ActiveRecord::Base.connection.select_value("SELECT environment FROM billie_release.target LIMIT 1")
  rescue ActiveRecord::StatementInvalid
    nil
  end

  def check!(target, io: $stdin, approval: ENV["BILLIE_RELEASE_APPROVAL"])
    raise Refused, "TARGET must be one of #{TARGETS.join(", ")}" unless TARGETS.include?(target)
    actual = database_target
    raise Refused, "the database says it is #{actual.inspect}, not #{target.inspect}; nothing was changed" unless actual == target
    raise Refused, "two-factor sign-in is unavailable here (no Active Record encryption keys), so the accounts would be password-only" unless two_factor_authentication_enabled?
    return unless target == "production"
    raise Refused, "Production needs an interactive terminal (owner only)" unless io.tty?
    raise Refused, "Production needs BILLIE_RELEASE_APPROVAL (the owner's reference for this run)" if approval.to_s.strip.empty?
  end

  def secrets_path(target, home: Dir.home, now: Time.now.utc)
    dir = File.join(home, ".billieweather-release", "official-accounts")
    FileUtils.mkdir_p(dir, mode: 0o700)
    File.chmod(0o700, dir)
    File.join(dir, "#{target}-#{now.strftime("%Y%m%dT%H%M%SZ")}-two-factor.txt")
  end

  def ask_password(email, prompt)
    first = prompt.call("Password for #{email}: ")
    second = prompt.call("Repeat the password for #{email}: ")
    raise Refused, "the two passwords for #{email} differ; nothing was created for it" unless first == second
    first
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

  def enroll_two_factor(user, replace_unreadable: false)
    if replace_unreadable
      # Assigning over a secret this environment cannot decrypt makes dirty tracking decrypt it first.
      User.where(id: user.id).update_all(otp_secret: nil, otp_backup_codes: nil)
      user.reload
    end
    user.otp_secret = User.generate_otp_secret
    codes = user.generate_otp_backup_codes!
    user.otp_required_for_login = true
    user.save!
    UserSession.revoke_all!(user, reason: "signed_out_elsewhere") # existing reasons only (UserSession::REASONS)
    issuer = I18n.t("application.name", locale: :en)
    {uri: user.otp_provisioning_uri("#{issuer}:#{user.email}", issuer: issuer), backup_codes: codes}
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

  # true: a secret this environment can decrypt; false: none; nil: one it cannot decrypt. That happens in
  # Development when the encryption keys changed (each Dev snapshot used to derive its own). Nobody can pass
  # that second factor, so Development re-enrolls the official account. In Production an unreadable secret
  # means the keys are misconfigured, and re-enrolling would only bury the problem, so it refuses.
  def second_factor_readable?(user, target)
    user.otp_secret.present?
  rescue ActiveRecord::Encryption::Errors::Decryption
    raise Refused, "#{user.email}'s two-factor secret cannot be decrypted with this environment's keys; check the encryption keys" unless target == "development"
    nil
  end

  # Returns [[email, status], ...] and the path of the secrets file (nil when nothing was enrolled). Each
  # enrollment is written and flushed to the file inside that account's transaction, so a failed write rolls
  # the enrollment back instead of leaving an account whose second factor nobody holds.
  def provision(target, prompt:, out: $stdout, home: Dir.home)
    file = nil
    path = nil
    report = ACCOUNTS.map do |email, nickname|
      status = ActiveRecord::Base.transaction do
        user = User.find_by(email: email)
        created = user.nil?
        user ||= create_account(email, nickname, ask_password(email, prompt))
        record_unverified(user)
        readable = second_factor_readable?(user, target)
        if user.otp_required_for_login && readable
          created ? "created" : "exists, two-factor already required (unchanged)"
        else
          enrollment = enroll_two_factor(user, replace_unreadable: readable.nil?)
          unless file
            path = secrets_path(target, home: home)
            file = File.open(path, File::WRONLY | File::CREAT | File::EXCL, 0o600)
            file.puts "# BillieWeather #{target} official accounts: import each URI into an authenticator, keep the backup codes offline, then delete this file."
          end
          file.puts "", email, enrollment[:uri], "backup codes: #{enrollment[:backup_codes].join(" ")}"
          file.flush
          file.fsync
          if created then "created, two-factor required"
          elsif readable.nil? then "exists, unreadable two-factor secret replaced (password and data unchanged)"
          else "exists, two-factor now required (password and data unchanged)"
          end
        end
      end
      out.puts "#{email}: #{status}"
      [email, status]
    end
    out.puts "Two-factor enrollment secrets: #{path} (mode 0600, not printed)." if path
    [report, path]
  ensure
    file&.close
  end
end

namespace :billie do
  namespace :official_accounts do
    desc "Owner-only: create the four official accounts (if missing) and require two-factor sign-in. TARGET=development|production"
    task provision: :environment do
      target = ENV["TARGET"].to_s
      begin
        BillieOfficialAccounts.check!(target)
        if target == "production"
          print "Type production to continue: "
          abort "Cancelled." unless $stdin.gets.to_s.strip == "production"
        end
        prompt = ->(label) { $stdin.tty? ? IO.console.getpass(label) : abort("A missing account needs its password typed at a terminal.") }
        BillieOfficialAccounts.provision(target, prompt: prompt)
      rescue BillieOfficialAccounts::Refused => error
        abort "Refused: #{error.message}"
      end
    end
  end
end
