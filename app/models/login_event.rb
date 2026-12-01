# One sign-in attempt (docs/operations/LOGIN_HISTORY.md). Written by LoginEvents::Recorder (live) and
# LoginEvents::Recovery (recovered); never updated by a later sign-in.
class LoginEvent < ApplicationRecord
  STATUSES = %w[success failure].freeze
  SOURCES = %w[live recovered].freeze
  PLATFORMS = %w[web macos windows linux ios android unknown].freeze
  PLATFORM_LABELS = {"web" => "Web", "macos" => "macOS app", "windows" => "Windows app", "linux" => "Linux app",
                     "ios" => "iOS app", "android" => "Android app", "unknown" => "Unknown"}.freeze
  METHOD_LABELS = {
    "password" => "Password", "password_two_factor" => "Password + two-factor code", "remember_me" => "Remember me",
    "google" => "Google", "google_one_tap" => "Google One Tap", "google_sign_up" => "Google sign-up",
    "app_password" => "App: password", "app_password_two_factor" => "App: password + two-factor code",
    "app_google" => "App: Google", "password_reset" => "Password reset", "registration" => "Registration",
    "email_verification" => "Email verification", "demo" => "Explore Demo",
    "demo_studio_workspace" => "Demo Data Studio workspace", "demo_studio_return" => "Demo Data Studio return",
    "web_session" => "Website session (method not recorded)", "app_session" => "App session (method not recorded)",
    "unknown" => "Not recorded"
  }.freeze

  belongs_to :user, optional: true

  validates :status, inclusion: {in: STATUSES}
  validates :source, inclusion: {in: SOURCES}
  validates :client_platform, inclusion: {in: PLATFORMS}
  validates :authentication_method, presence: true

  scope :newest_first, -> { order(occurred_at: :desc, id: :desc) }
  scope :successful, -> { where(status: "success") }

  def method_label = METHOD_LABELS.fetch(authentication_method, authentication_method.to_s.humanize)
  def platform_label = PLATFORM_LABELS.fetch(client_platform, client_platform.to_s)
  def recovered? = source == "recovered"
end
