module Finance
  # The website's Settings sections, generated from the shared registry (Finance::SettingsRegistry):
  # one panel per section, each in exactly one of the seven tabs. Add a panel by adding it to
  # packages/shared-types/schema/settings-registry.json and a partial in
  # app/views/finance/settings/sections/. A section tied to a Feature Library `module` is shown only
  # while that module can be used on the website. The apps render the same registry
  # (clients/universal/src/settings/registry.tsx).
  module SettingsSections
    module_function

    def all = SettingsRegistry::SECTIONS.select(&:on?)

    def visible(category = nil)
      all.select { |section| (category.nil? || section.category == category.to_s) && (section.module_id.nil? || ModuleCatalog.enabled?(section.module_id)) }
    end

    def category_of(section_id) = SettingsRegistry.section(section_id)&.category || SettingsRegistry::DEFAULT_CATEGORY

    def anchor_of(section_id) = SettingsRegistry.section(section_id)&.anchor
  end
end
