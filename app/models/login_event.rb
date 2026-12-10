# One sign-in attempt (docs/operations/LOGIN_HISTORY.md). Written by LoginEvents::Recorder (live) and
# LoginEvents::Recovery (recovered); never updated by a later sign-in.
class LoginEvent < ApplicationRecord
  STATUSES = %w[success failure].freeze
  SOURCES = %w[live recovered].freeze
  PLATFORMS = %w[web macos windows linux ios android unknown].freeze
  PLATFORM_LABELS = {"web" => "Web", "macos" => "macOS app", "windows" => "Windows app", "linux" => "Linux app",
                     "ios" => "iOS app", "android" => "Android app", "unknown" => "Unknown"}.freeze
  METHOD_LABELS = {
    "password" => "Password", "remember_me" => "Remember me",
    "google" => "Google", "google_one_tap" => "Google One Tap", "google_sign_up" => "Google sign-up",
    "app_password" => "App: password",
    "app_google" => "App: Google", "password_reset" => "Password reset", "registration" => "Registration",
    "email_verification" => "Email verification", "demo" => "Explore Demo",
    "demo_studio_workspace" => "Demo Data Studio workspace", "demo_studio_return" => "Demo Data Studio return",
    "password_reauth" => "Password confirmation (irreversible action)",
    "google_reauth" => "Google confirmation (irreversible action)",
    "web_session" => "Website session (method not recorded)", "app_session" => "App session (method not recorded)",
    "unknown" => "Not recorded"
  }.freeze

  belongs_to :user, optional: true

  validates :status, inclusion: {in: STATUSES}
  validates :source, inclusion: {in: SOURCES}
  validates :client_platform, inclusion: {in: PLATFORMS}
  validates :authentication_method, presence: true

  scope :newest_first, -> { order(occurred_at: :desc, id: :desc) }
  # Confirming an irreversible action (RecentAuthentication) is recorded here too, but it is not a sign-in: it
  # opens no session and Devise's sign_in_count does not count it.
  REAUTHENTICATION_METHODS = %w[password_reauth google_reauth].freeze

  scope :sign_ins, -> { where.not(authentication_method: REAUTHENTICATION_METHODS) }
  scope :successful, -> { sign_ins.where(status: "success") }

  def method_label = METHOD_LABELS.fetch(authentication_method, authentication_method.to_s.humanize)
  def platform_label = PLATFORM_LABELS.fetch(client_platform, client_platform.to_s)
  def recovered? = source == "recovered"
end
