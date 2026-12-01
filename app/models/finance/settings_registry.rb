require "json"

module Finance
  # The Settings Center registry, read from packages/shared-types/schema/settings-registry.json — the
  # same file the apps import (packages/shared-types/src/settings.ts). Seven permanent tabs in a fixed
  # order, the tab of every section on each surface, each setting's scope and synchronization policy,
  # and where every pre-2026-11-29 Settings anchor now lives. The website reads no optional features and
  # no AI connection groups: AI Connections is a developer-only feature of the Mac Dev App
  # (docs/architecture/ai-architecture-v2.md §2), and the website has no switch for it.
  # Both sides replay packages/shared-types/fixtures/settings-registry-cases.json.
  module SettingsRegistry
    PATH = Rails.root.join("packages/shared-types/schema/settings-registry.json")
    SCHEMA = JSON.parse(File.read(PATH)).freeze
    SURFACE = "web"

    Category = Data.define(:id, :order, :slug, :label) do
      def label_for(locale = I18n.locale) = label[locale.to_s] || label.fetch("en")
    end

    Section = Data.define(:id, :category, :surfaces, :scope, :sync, :sensitive, :module_id, :anchor) do
      def on?(surface = SURFACE) = surfaces.include?(surface)
      def partial = "finance/settings/sections/#{id}"
    end

    CATEGORIES = SCHEMA.fetch("categories").map { |raw| Category.new(id: raw.fetch("id"), order: raw.fetch("order"), slug: raw.fetch("slug"), label: raw.fetch("label").freeze) }.sort_by(&:order).freeze
    CATEGORY_IDS = CATEGORIES.map(&:id).freeze
    DEFAULT_CATEGORY = SCHEMA.fetch("default_category")
    SECTIONS = SCHEMA.fetch("sections").map do |raw|
      Section.new(id: raw.fetch("id"), category: raw.fetch("category"), surfaces: raw.fetch("surfaces").freeze, scope: raw.fetch("scope"), sync: raw.fetch("sync"),
        sensitive: raw.fetch("sensitive"), module_id: raw["module"], anchor: raw["anchor"] || "settings-#{raw.fetch("id").tr("_", "-")}")
    end.freeze
    LEGACY_ANCHORS = SCHEMA.fetch("legacy_anchors").freeze

    module_function

    def title(locale = I18n.locale) = SCHEMA.fetch("title")[locale.to_s] || SCHEMA.fetch("title").fetch("en")

    def tagline(locale = I18n.locale) = SCHEMA.fetch("tagline")[locale.to_s] || SCHEMA.fetch("tagline").fetch("en")

    def category(id) = CATEGORIES.find { |entry| entry.id == id.to_s }

    # A known tab id, or the default tab for anything else.
    def category_id(value) = CATEGORY_IDS.include?(value.to_s) ? value.to_s : DEFAULT_CATEGORY

    def section(id) = SECTIONS.find { |entry| entry.id == id.to_s }

    def sections_for(category_id, surface: SURFACE) = SECTIONS.select { |entry| entry.category == category_id.to_s && entry.on?(surface) }

    # Where a Settings anchor used before the seven tabs now lives: {"category" => ...}. Anchors of the
    # retired website AI Connections page land in Features & Sidebar, next to BillieWeather AI.
    def legacy_target(anchor) = LEGACY_ANCHORS[anchor.to_s.delete_prefix("#")]

    # A label of the About BillieWeather section ("title", "fields.version", "environments.production").
    def about_label(path, locale = I18n.locale)
      text = SCHEMA.fetch("about").dig(*path.to_s.split("."))
      text.is_a?(Hash) ? (text[locale.to_s] || text.fetch("en")) : path.to_s
    end
  end
end
