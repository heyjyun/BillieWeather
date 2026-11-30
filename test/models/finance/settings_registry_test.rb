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
    (REGISTRY::CATEGORIES + REGISTRY::FEATURES + REGISTRY::AI_CONNECTION_GROUPS).each do |entry|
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

  test "language is its own tab and AI Connections is a feature, not a tab" do
    refute_includes REGISTRY.sections_for("appearance").map(&:id), "interface_language"
    refute_includes REGISTRY::CATEGORY_IDS, "ai_connections"
    refute REGISTRY::SECTIONS.any? { |section| section.id.start_with?("ai_accounts", "ai_preferences", "ai_usage") }
    feature = REGISTRY.feature("ai_connections")
    expected = CASES.dig("optional_features", "ai_connections")
    assert_equal expected.fetch("default_enabled"), feature.default_enabled
    assert_equal expected.fetch("never_disables"), feature.never_disables
    assert_equal expected.dig("destination", "web"), feature.route
  end

  test "scopes keep device settings on the device" do
    CASES.fetch("scopes").each { |id, scope| assert_equal scope, REGISTRY.section(id).scope, id }
  end

  test "every legacy Settings anchor has a new home" do
    CASES.fetch("legacy").each do |anchor, target|
      target.nil? ? assert_nil(REGISTRY.legacy_target(anchor)) : assert_equal(target, REGISTRY.legacy_target(anchor), anchor)
    end
    REGISTRY::LEGACY_ANCHORS.each_value do |target|
      assert(target.key?("feature") ? REGISTRY.feature(target["feature"]) : REGISTRY::CATEGORY_IDS.include?(target["category"]))
    end
  end

  test "AI connection groups cover every provider family" do
    CASES.fetch("ai_groups").each { |family, group| assert_equal group, REGISTRY.ai_group_for(family), family }
    Ai::ProviderCatalog::ALL.each { |definition| assert REGISTRY.ai_group_for(definition.family), definition.key }
  end
end
