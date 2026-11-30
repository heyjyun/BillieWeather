# Links into the Settings Center (Finance::SettingsRegistry). Controllers redirect to a section by its
# panel id (e.g. "settings-currency"); this finds the tab that holds it now, so every redirect lands
# on the right tab.
module SettingsPaths
  extend ActiveSupport::Concern

  included do
    helper_method :settings_anchor_path
  end

  private

  def settings_anchor_path(anchor = nil)
    return finance_settings_path if anchor.blank?
    target = Finance::SettingsRegistry.legacy_target(anchor)
    target ? finance_settings_category_path(target.fetch("category"), anchor: anchor) : finance_settings_path(anchor: anchor)
  end
end
