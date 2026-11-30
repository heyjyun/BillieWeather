# Links into the Settings Center (Finance::SettingsRegistry). Controllers redirect to a section by its
# panel id (e.g. "settings-currency"); this finds the tab that holds it now, so every redirect lands
# on the right tab. Anchors of the AI Connections page go there while the feature is on, and to its
# switch in Features & Sidebar while it is off.
module SettingsPaths
  extend ActiveSupport::Concern

  included do
    helper_method :settings_anchor_path, :ai_connections_enabled?, :ai_connections_feature
  end

  private

  def settings_anchor_path(anchor = nil)
    return finance_settings_path if anchor.blank?
    target = Finance::SettingsRegistry.legacy_target(anchor)
    if target&.key?("feature")
      # While AI Connections is off, BillieWeather AI's own plan, usage and limits live in Features &
      # Sidebar; the connection list itself is reached through the switch.
      return finance_ai_connections_path(anchor: anchor) if ai_connections_enabled?
      finance_settings_category_path("features", anchor: (anchor == "settings-ai-accounts") ? "settings-optional-features" : "settings-official-ai")
    elsif target
      finance_settings_category_path(target.fetch("category"), anchor: anchor)
    else
      finance_settings_path(anchor: anchor)
    end
  end

  def ai_connections_feature = @ai_connections_feature ||= Ai::Preference.for(current_user)

  def ai_connections_enabled? = current_user.present? && ai_connections_feature.custom_connections_enabled?
end
