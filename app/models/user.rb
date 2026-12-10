class User < ApplicationRecord
  include Users::Base
  include Roles::User

  attr_readonly :finance_owner_uid

  # Explore Demo account (Finance::DemoAccount): synthetic data, no real-data features, no BillieWeather AI.
  def demo? = Finance::DemoAccount.demo?(self)

  # Administrator access (owner policy 2026-12-01, final): an ordinary signed-in session of an account whose
  # immutable finance_owner_uid the server lists in BILLIE_ADMIN_OWNER_IDS. Checked on every request. No second
  # factor, separate administrator sign-in or emailed binding is required. Never granted by an email address
  # (addresses can be submitted at sign-up and changed later) or a numeric user id (ids differ between databases),
  # and never to app agents or demo accounts.
  def developer?
    return false unless persisted? && platform_agent_of_id.nil? && finance_owner_uid.present? && !demo?

    ENV.fetch("BILLIE_ADMIN_OWNER_IDS", "").split(",").any? { |entry| entry.strip.downcase == finance_owner_uid }
  end

  # The one place the nickname rules live on the server. services/identity-api/identity_api/validation.py
  # and clients/universal/src/services/profile.ts mirror them (same limit, same normalization).
  NICKNAME_MAX = 40
  # At least one letter, mark, number, punctuation or symbol: whitespace and invisible format
  # characters alone (e.g. a zero-width space) are not a nickname. Any script is welcome.
  NICKNAME_VISIBLE = /[\p{L}\p{M}\p{N}\p{P}\p{S}]/

  # Set by the screens where a person edits their nickname, so clearing it there is refused
  # even for an older account that never had one.
  attr_accessor :editing_nickname

  has_one :finance_profile, class_name: "Finance::Profile", dependent: :destroy
  # Unified AI Runtime (docs/architecture/ai-runtime.md): per-user, never shared. ai_connections is
  # legacy (the retired website AI Connections): kept, and deleted with the account, but never used.
  has_many :ai_connections, class_name: "Ai::Connection", dependent: :delete_all
  has_one :ai_preference, class_name: "Ai::Preference", dependent: :delete
  has_one :ai_subscription, class_name: "Ai::Subscription", dependent: :delete
  has_many :ai_usage_events, class_name: "Ai::UsageEvent", dependent: :delete_all
  has_many :finance_statements, class_name: "Finance::Statement", dependent: :destroy
  has_many :finance_transactions, class_name: "Finance::Transaction", dependent: :destroy
  has_many :finance_insights, class_name: "Finance::Insight", dependent: :destroy
  has_many :finance_merchant_rules, class_name: "Finance::MerchantRule", dependent: :destroy
  # Standing "always tag future X as Y" rules (Finance::TagRule) and their per-transaction "don't
  # re-add this" suppressions (Finance::TagRuleSuppression).
  has_many :finance_tag_rules, class_name: "Finance::TagRule", dependent: :destroy
  has_many :finance_tag_rule_suppressions, class_name: "Finance::TagRuleSuppression", dependent: :delete_all
  has_many :finance_custom_categories, class_name: "Finance::CustomCategory", dependent: :delete_all # legacy table, kept for rollback
  # The category tree (docs/architecture/category-hierarchy.md). One DELETE removes parents and children together.
  has_many :finance_categories, class_name: "Finance::Category", dependent: :delete_all
  has_many :finance_category_proposals, class_name: "Finance::CategoryProposal", dependent: :delete_all
  has_many :finance_statement_drafts, class_name: "Finance::StatementDraft", dependent: :destroy
  has_many :finance_bank_accounts, class_name: "Finance::BankAccount", dependent: :destroy
  # Fixed Assets: rows go with the user (ON DELETE CASCADE); documents are purged with the asset.
  has_many :finance_fixed_assets, class_name: "Finance::FixedAsset", dependent: :destroy
  has_many :finance_local_database_reports, class_name: "Finance::LocalDatabaseReport", dependent: :delete_all
  has_many :finance_local_devices, class_name: "Finance::LocalDevice", dependent: :delete_all
  has_many :finance_local_database_audits, class_name: "Finance::LocalDatabaseAudit", dependent: :delete_all
  has_many :finance_command_executions, class_name: "Finance::CommandExecution", dependent: :delete_all
  has_many :finance_transaction_links, class_name: "Finance::TransactionLink", dependent: :delete_all
  has_many :finance_audit_events, class_name: "Finance::AuditEvent", dependent: :delete_all
  has_many :finance_organize_runs, class_name: "Finance::OrganizeRun", dependent: :delete_all
  has_many :finance_budgets, class_name: "Finance::Budget", dependent: :delete_all
  has_many :finance_recurring_rules, class_name: "Finance::RecurringRule", dependent: :delete_all
  has_many :finance_merchants, class_name: "Finance::Merchant", dependent: :delete_all
  has_many :finance_projects, class_name: "Finance::Project", dependent: :delete_all
  has_many :finance_tags, class_name: "Finance::Tag", dependent: :delete_all
  has_many :finance_category_settings, class_name: "Finance::CategorySetting", dependent: :delete_all # legacy table, kept for rollback
  has_many :finance_books, class_name: "Finance::Book", dependent: :delete_all
  has_many :finance_receipts, class_name: "Finance::Receipt", dependent: :destroy
  has_many :finance_receipt_matches, class_name: "Finance::ReceiptMatch", dependent: :delete_all
  has_many :finance_capture_tokens, class_name: "Finance::CaptureToken", dependent: :delete_all
  has_many :finance_assistant_messages, class_name: "Finance::AssistantMessage", dependent: :delete_all
  # Feature Library view preferences (not financial data; kept by "Delete my financial data").
  has_many :finance_module_preferences, class_name: "Finance::ModulePreference", dependent: :delete_all
  has_many :finance_user_institutions, class_name: "Finance::UserInstitution", dependent: :destroy
  has_many :finance_account_categories, class_name: "Finance::AccountCategory", dependent: :destroy
  has_many :finance_crypto_holdings, class_name: "Finance::CryptoHolding", dependent: :destroy
  # Connect (Financial Data Hub §8): institution connections, the accounts they discover, and the
  # audit log (Finance::ConnectionEvent) all go with the account they belong to.
  has_many :finance_institution_connections, class_name: "Finance::InstitutionConnection", dependent: :destroy
  has_many :finance_connected_accounts, class_name: "Finance::ConnectedAccount", dependent: :destroy
  has_many :finance_connection_events, class_name: "Finance::ConnectionEvent", dependent: :destroy
  has_many :user_sessions, dependent: :delete_all
  # Honorary badges (not roles: they grant no permissions) and private support-payment access.
  has_many :community_honors, class_name: "Community::Honor", dependent: :destroy
  has_one :community_support_access, class_name: "Community::SupportAccess", dependent: :destroy
  validates :google_uid, length: {maximum: 255}, uniqueness: true, allow_nil: true
  before_validation :normalize_usage_region
  before_validation :normalize_nickname
  before_validation :normalize_cloud_database_name
  # In the same transaction as the new password: every app and browser signs in again.
  after_update -> { UserSession.revoke_all!(self, reason: "password_changed") }, if: :saved_change_to_encrypted_password?
  # Password provenance (docs/architecture/account-reauthentication.md). password_chosen_at says a person chose or
  # typed this password; NULL means "not known" (a password generated for a Google account, or a row from before
  # the column). Any new password clears it unless the code path that set it marked it as the person's own.
  attr_writer :password_chosen
  before_save :record_password_provenance, if: :will_save_change_to_encrypted_password?
  after_save -> { @password_chosen = nil }
  validates :usage_region, inclusion: {in: UsageRegion::CODES}, allow_nil: true
  validates :nickname, length: {maximum: NICKNAME_MAX}
  validates :nickname, presence: true, if: :nickname_required?
  validate :nickname_has_no_control_characters
  validates :cloud_database_name, length: {maximum: 60}

  # What the website's session cookie holds. Devise stores the id and password salt; the third value is
  # a UserSession secret, so signing out on the server also ends copies of the cookie.
  def self.serialize_into_session(user)
    super + [UserSession.issue!(user, kind: "web").last]
  end

  # nil signs the browser out: unknown, expired or revoked sessions, and cookies from before UserSession.
  def self.serialize_from_session(key, salt, secret = nil)
    user = super(key, salt)
    user if user && UserSession.active_for(secret, kind: "web", user: user)
  end

  # bcrypt raises ArgumentError on a NUL byte, and Devise hashes inside `password=`, so a NUL new password
  # (settings change, reset form, any update) used to be a 500 (VL2-5, nightly row 18). Such a password is kept
  # unhashed only long enough to fail validation; encrypted_password is never touched.
  def password=(new_password)
    return super unless new_password.is_a?(String) && new_password.include?("\0")
    @password = new_password
  end

  validate :password_has_no_nul_byte

  # The reset form and the change-password forms (Settings, Bullet Train's account page): the person typed it.
  def reset_password(new_password, new_password_confirmation)
    self.password_chosen = true
    super
  ensure
    @password_chosen = nil # a failed save must not mark a later, generated password as chosen
  end

  def update_with_password(params, *options)
    self.password_chosen = true
    super
  ensure
    @password_chosen = nil # a failed save must not mark a later, generated password as chosen
  end

  # A right password is proof that someone knows it, and nobody ever saw a generated one. So every password
  # sign-in (website, apps) and every password confirmation settles the provenance of an older account.
  def valid_password?(password)
    super.tap { |valid| note_password_chosen if valid }
  end

  # BillieWeather does not ask for a legal name; people choose a nickname instead.
  def name
    nickname.presence || email
  end

  # The name to greet someone by, or nil. Never falls back to the email address: a greeting
  # without a name reads better than "Good morning, jyun@example.com!".
  def preferred_name
    nickname.presence
  end

  # Older accounts (created while the nickname was optional) are asked, gently, to add one.
  # Today's date where the person lives. Rails runs in UTC, so Date.current turns over at 18:00 or
  # 19:00 in Chicago; every person-facing "today" (this month, balance dates, file names) uses this.
  FINANCE_DEFAULT_TIME_ZONE = "America/Chicago"

  def finance_today(now = Time.current)
    zone = ActiveSupport::TimeZone[time_zone.to_s] if time_zone.present?
    now.in_time_zone(zone || FINANCE_DEFAULT_TIME_ZONE).to_date
  end

  def needs_nickname?
    platform_agent_of_id.nil? && nickname.blank?
  end

  # An API application has no nickname; its name is kept in first_name (Platform::Application).
  def full_name
    nickname.presence || (platform_agent_of_id ? first_name.to_s : "")
  end

  def details_provided?
    current_team&.name.present?
  end

  def formatted_email_address
    email
  end

  # Country / Region is an optional preference (localized guidance, regional defaults, tax jurisdiction).
  # It never gates access, and the reporting currency is a separate setting that does not depend on it.
  def usage_region_set?
    usage_region.present?
  end

  # Every account is a Member; Founding Member and Founding Patron stack on top.
  def community_badges
    ["member"] + Community::Honor::KINDS.select { |kind| active_honor_kinds.include?(kind) }
  end

  def founding_member?
    active_honor_kinds.include?("founding_member")
  end

  def founding_patron?
    active_honor_kinds.include?("founding_patron")
  end

  # Invited by an admin to see the personal payment QR codes.
  def support_payments_viewer?
    community_support_access&.active? || false
  end

  def support_payment_note
    Community.payment_note_for(self)
  end

  # Welcome mail is optional; account creation does not depend on paid email delivery.
  # The locale is captured now because the mail is delivered later, outside this request.
  def send_welcome_email
    return unless MailDeliveryState.available?
    WelcomeMailer.with(locale: I18n.locale.to_s).welcome(self).deliver_later
  rescue BilliePostmarkDelivery::Error
    Rails.logger.warn("Optional welcome email could not be delivered.")
  end

  # Devise saves the lock, then emails unlock instructions (unlock_strategy :both). If that email cannot be
  # delivered, the account is still locked and still unlocks itself after unlock_in; a failed delivery
  # must not turn the lockout (web code step, app API, password attempts) into a 500.
  def lock_access!(opts = {})
    super
  rescue BilliePostmarkDelivery::Error, Net::SMTPError, IOError, SystemCallError, Timeout::Error => error
    raise unless access_locked? && persisted? && !locked_at_changed?
    Rails.logger.warn("Account locked; unlock instructions not delivered (#{error.class})")
    true
  end
  # 🚅 add concerns above.

  # 🚅 add belongs_to associations above.

  # 🚅 add has_many associations above.

  # 🚅 add oauth providers above.

  # 🚅 add has_one associations above.

  # 🚅 add scopes above.

  # 🚅 add validations above.

  # 🚅 add callbacks above.

  # 🚅 add delegations above.

  # 🚅 add methods above.

  private

  def password_has_no_nul_byte
    errors.add(:password, :invalid) if @password.is_a?(String) && @password.include?("\0")
  end

  def record_password_provenance
    return if will_save_change_to_password_chosen_at?
    self.password_chosen_at = @password_chosen ? Time.current : nil
  end

  # Written once, outside validations and callbacks. Never fails the check it follows (read-only standby).
  def note_password_chosen
    return unless persisted? && password_chosen_at.nil? && !encrypted_password_changed?
    # A savepoint: a refused write must not abort a transaction the check is part of.
    self.class.transaction(requires_new: true) { update_columns(password_chosen_at: Time.current) }
  rescue ActiveRecord::ActiveRecordError
    nil
  end

  def active_honor_kinds
    community_honors.loaded? ? community_honors.select(&:active?).map(&:kind) : community_honors.active.pluck(:kind)
  end

  def normalize_usage_region
    self[:usage_region] = usage_region.to_s.strip.upcase.presence
    # "Not set" is stored as NULL + usage_region_pending, which satisfies the users_usage_region_required
    # check (kept because Identity verifies it) without asking anyone to choose a region.
    self.usage_region_pending = usage_region.nil?
  end

  def normalize_cloud_database_name
    self.cloud_database_name = cloud_database_name.to_s.gsub(/[[:cntrl:]]/, "").squish.presence
  end

  def normalize_nickname
    squished = nickname.to_s.squish
    self.nickname = squished.match?(NICKNAME_VISIBLE) ? squished : nil
  end

  # New accounts must choose a nickname; existing accounts without one keep working, but once a
  # nickname is set (or someone edits it in settings) it cannot be cleared back to blank.
  def nickname_required?
    platform_agent_of_id.nil? && (new_record? || editing_nickname || will_save_change_to_nickname?)
  end

  def nickname_has_no_control_characters
    errors.add(:nickname, :invalid) if nickname&.match?(/\p{Cc}/)
  end
end
