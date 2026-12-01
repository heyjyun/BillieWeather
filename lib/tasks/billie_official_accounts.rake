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
# Owner policy (2026-11-30): sign-in is single factor. These accounts are not given two-factor; each needs its
# own password: eight decimal digits, or at least eight characters from three character classes.
# Address-like, common and reused passwords are refused.
#
# provision, per address:
# - Missing account: asks for the password twice at a hidden prompt (never in argv, env, files or logs) and
#   creates the user, the default team and the admin membership exactly like sign-up does
#   (services/identity-api/identity_api/accounts.py).
# - Existing account: never re-created, password and data unchanged.
# - The address is recorded as `unverified` in identity.email_verifications, never verified.
#
# single_factor (same TARGET checks): for the four addresses only, removes the two-factor requirement this task
# used to impose (secret and backup codes cleared), sets a new strong password and revokes the account's
# sessions. The password is typed twice at a hidden prompt, or with GENERATE=1 generated and written once to a
# 0600 file outside the repository. It is never printed. Nothing else about the account changes.
#
# Neither task grants Developer Access. That stays the per-environment BILLIE_ADMIN_OWNER_IDS list, and Developer
# Access still requires an account that turned on two-factor itself (User#developer?).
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

  def check!(target, io: $stdin, approval: ENV["BILLIE_RELEASE_APPROVAL"])
    raise Refused, "TARGET must be one of #{TARGETS.join(", ")}" unless TARGETS.include?(target)
    actual = database_target
    raise Refused, "the database says it is #{actual.inspect}, not #{target.inspect}; nothing was changed" unless actual == target
    return unless target == "production"
    raise Refused, "Production needs an interactive terminal (owner only)" unless io.tty?
    raise Refused, "Production needs BILLIE_RELEASE_APPROVAL (the owner's reference for this run)" if approval.to_s.strip.empty?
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

  # Removes the two-factor requirement this task used to impose, sets a new strong password and revokes the
  # sessions of each existing official account. Returns [report, path of the generated-passwords file or nil].
  # A generated password is written and flushed to the file inside that account's transaction, so a failed write
  # rolls the change back instead of leaving an account whose password nobody holds.
  def single_factor(target, prompt:, generate: false, out: $stdout, home: Dir.home)
    file = nil
    path = nil
    chosen = []
    report = ACCOUNTS.keys.map do |email|
      status = ActiveRecord::Base.transaction do
        user = User.find_by(email: email)
        next "missing (run provision)" unless user
        # update_columns: the old secret may be unreadable with this environment's keys; never decrypt it.
        User.where(id: user.id).update_all(otp_required_for_login: false, otp_secret: nil, otp_backup_codes: nil)
        user.reload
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
    confirm = lambda do |target|
      BillieOfficialAccounts.check!(target)
      if target == "production"
        print "Type production to continue: "
        abort "Cancelled." unless $stdin.gets.to_s.strip == "production"
      end
    end
    prompt = ->(label) { $stdin.tty? ? IO.console.getpass(label) : abort("Passwords are typed at a terminal (or use GENERATE=1 with single_factor).") }

    desc "Owner-only: create the four official accounts (if missing), single-factor with strong passwords. TARGET=development|production"
    task provision: :environment do
      confirm.call(ENV["TARGET"].to_s)
      BillieOfficialAccounts.provision(ENV["TARGET"].to_s, prompt: prompt)
    rescue BillieOfficialAccounts::Refused => error
      abort "Refused: #{error.message}"
    end

    desc "Owner-only: remove imposed two-factor from the official accounts, set strong passwords, revoke sessions. TARGET=… [GENERATE=1]"
    task single_factor: :environment do
      target = ENV["TARGET"].to_s
      confirm.call(target)
      BillieOfficialAccounts.single_factor(target, prompt: prompt, generate: ENV["GENERATE"] == "1")
    rescue BillieOfficialAccounts::Refused => error
      abort "Refused: #{error.message}"
    end
  end
end
