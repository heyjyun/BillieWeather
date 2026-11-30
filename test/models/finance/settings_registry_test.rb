require "test_helper"

# Replays packages/shared-types/fixtures/settings-registry-cases.json, the same cases the apps replay
# (clients/universal/test/settingsRegistry.test.ts), so the seven tabs cannot drift between platforms.
class Finance::SettingsRegistryTest < ActiveSupport::TestCase
  CASES = JSON.parse(File.read(Rails.root.join("packages/shared-types/fixtures/settings-registry-cases.json")))
  REGISTRY = Finance::SettingsRegistry

  test "seven permanent tabs in the approved order, with the approved names" do
    assert_equal CASES.fetch("category_order"), REGISTRY::CATEGORIES.map(&:id)
    CASES.fetch("labels").each do |locale, labels|
      assert_equal labels, REGISTRY::CATEGORIES.map { |category| category.label_for(locale) }, locale
    end
    CASES.fetch("title").each { |locale, title| assert_equal title, REGISTRY.title(locale) }
    CASES.fetch("tagline").each { |locale, tagline| assert_equal tagline, REGISTRY.tagline(locale) }
    assert_equal CASES.fetch("default_category"), REGISTRY::DEFAULT_CATEGORY
    assert_equal "features", REGISTRY.category_id("ai")
    assert_equal "language", REGISTRY.category_id("language")
  end

  test "every category is translated into every supported locale" do
    locales = YAML.load_file(Rails.root.join("config/locales/locales.yml"), aliases: true).fetch("locales").keys
    assert_equal %w[en zh-CN zh-TW ja ko es], locales
    REGISTRY::CATEGORIES.each do |entry|
      locales.each { |locale| assert entry.label[locale].present?, "#{entry.id} #{locale}" }
    end
    locales.each { |locale| assert REGISTRY::SCHEMA.dig("title", locale).present? && REGISTRY::SCHEMA.dig("tagline", locale).present?, locale }
  end

  test "each section sits in the expected tab on each surface" do
    CASES.dig("sections").each do |surface, categories|
      categories.each do |category, ids|
        assert_equal ids, REGISTRY.sections_for(category, surface: surface).map(&:id), "#{surface} #{category}"
      end
    end
    assert_equal REGISTRY::SECTIONS.map(&:id).uniq, REGISTRY::SECTIONS.map(&:id), "section ids are unique"
    REGISTRY::SECTIONS.each do |section|
      assert_includes REGISTRY::CATEGORY_IDS, section.category
      assert_includes REGISTRY::SCHEMA.fetch("scopes"), section.scope
      assert_includes REGISTRY::SCHEMA.fetch("sync_policies"), section.sync
    end
  end

  test "language is its own tab and the website has no AI Connections anywhere" do
    refute_includes REGISTRY.sections_for("appearance").map(&:id), "interface_language"
    refute_includes REGISTRY::CATEGORY_IDS, "ai_connections"
    refute REGISTRY::SECTIONS.any? { |section| section.id.start_with?("ai_accounts", "ai_preferences", "ai_usage") }
    web = REGISTRY::CATEGORY_IDS.flat_map { |category| REGISTRY.sections_for(category).map(&:id) }
    refute_includes web, "optional_features"
    refute REGISTRY.respond_to?(:feature), "the website reads no optional features"
    %w[optional_features ai_connection_groups].each { |key| refute REGISTRY::SCHEMA.key?(key), key }
    refute_match(/AI Connections|ai_connections/, File.read(REGISTRY::PATH), "the shared registry every public surface bundles never names it")
  end

  test "scopes keep device settings on the device" do
    CASES.fetch("scopes").each { |id, scope| assert_equal scope, REGISTRY.section(id).scope, id }
  end

  test "every legacy Settings anchor has a new home" do
    CASES.fetch("legacy").each do |anchor, target|
      target.nil? ? assert_nil(REGISTRY.legacy_target(anchor)) : assert_equal(target, REGISTRY.legacy_target(anchor), anchor)
    end
    REGISTRY::LEGACY_ANCHORS.each_value { |target| assert_includes REGISTRY::CATEGORY_IDS, target.fetch("category") }
  end
end
