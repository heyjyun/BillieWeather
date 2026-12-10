require "test_helper"

# Non-suffixed multi-locale files (config/locales/<name>.yml holding several locales as top-level keys) are
# invisible to LocaleCompletenessTest, which only reads <group>.<locale>.yml. This test covers them: every
# English key exists, non-empty, in every supported language with the same %{variables}.
class MultiLocaleFilesTest < ActiveSupport::TestCase
  LOCALES = YAML.safe_load_file(Rails.root.join("config/locales/locales.yml"), aliases: true).fetch("locales").keys.freeze
  PLURAL_KEYS = %w[zero one two few many other].freeze

  def self.multi_locale_files
    Dir[Rails.root.join("config/locales/*.yml")].sort.select do |path|
      data = YAML.safe_load_file(path, aliases: true, permitted_classes: [Symbol])
      data.is_a?(Hash) && (data.keys.map(&:to_s) & LOCALES).size >= 2 && File.basename(path) != "locales.yml"
    end
  end

  def flatten(hash, prefix = nil)
    hash.each_with_object({}) do |(key, value), result|
      path = [prefix, key].compact.join(".")
      if value.is_a?(Hash) && !(value.keys.map(&:to_s) - PLURAL_KEYS).empty?
        result.merge!(flatten(value, path))
      else
        result[path] = value
      end
    end
  end

  def variables(value)
    Array(value.is_a?(Hash) ? value.values : value).flat_map { |text| text.to_s.scan(/%\{(\w+)\}/).flatten }.to_set
  end

  test "the multi-locale file scan finds billie_quick_entry" do
    assert_includes self.class.multi_locale_files.map { |path| File.basename(path) }, "billie_quick_entry.yml"
  end

  multi_locale_files.each do |path|
    name = File.basename(path)
    test "#{name}: every English key is present in every language, with the same variables" do
      data = YAML.safe_load_file(path, aliases: true, permitted_classes: [Symbol])
      english = flatten(data.fetch("en"))
      (LOCALES - ["en"]).each do |locale|
        assert data.key?(locale), "#{name} has no #{locale} section"
        translated = flatten(data[locale] || {})
        missing = english.keys - translated.keys
        assert_empty missing, "#{name} #{locale} is missing #{missing.first(10).join(", ")}"
        english.each do |key, value|
          assert translated[key].present?, "#{name} #{locale}: #{key} is empty"
          extra = variables(translated[key]) - variables(value)
          assert_empty extra, "#{name} #{locale}: #{key} uses variables English does not pass"
          dropped = variables(value) - variables(translated[key]) - ["count"]
          assert_empty dropped, "#{name} #{locale}: #{key} drops variables"
        end
      end
    end
  end
end
