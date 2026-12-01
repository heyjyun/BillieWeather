require "test_helper"

# Translation completeness (runs in CI with the rest of the suite). For every locale file group
# config/locales/<group>.<locale>.yml and every language in config/locales/locales.yml:
#
# - the group has a file for every supported language;
# - every English key exists in every language (a pluralized hash such as one/other counts as one entry,
#   because languages without plural forms may use a single string), so nothing falls back to English;
# - no value is empty;
# - a translation uses only %{variables} that English passes (others raise at runtime), and uses every
#   variable English uses, so no amount, date or name is dropped;
# - the Fixed Assets and Feature Library groups, built for every language at once, have exactly the
#   English key set (no extra or stale keys) and no value identical to English apart from names and codes.
class LocaleCompletenessTest < ActiveSupport::TestCase
  LOCALES = YAML.safe_load_file(Rails.root.join("config/locales/locales.yml"), aliases: true).fetch("locales").keys.freeze
  PLURAL_KEYS = %w[zero one two few many other].freeze
  STRICT_GROUPS = %w[fixed_assets billie_modules].freeze
  # Values that are the same in every language (brand names, codes, abbreviations, numbers).
  # Deliberately kept in English in these languages by the owner (commit 541247f, "Match global Settings and
  # sidebar to the product reference").
  INTENTIONALLY_ENGLISH = {"billie.modules.names.ai_assistant" => %w[zh-CN zh-TW]}.freeze
  SAME_EVERYWHERE = /\A[\s\d%{}()·.,:+\-–$€£¥₩\/]*\z|\A(?:BillieWeather(?: AI)?|PDF|TXT|CSV|NOI|ROI|IRR|OK|Email|AI)\z/

  def self.groups
    pattern = /\A(.+)\.(#{LOCALES.map { |locale| Regexp.escape(locale) }.join("|")})\z/
    Dir[Rails.root.join("config/locales/*.yml")].filter_map { |path| File.basename(path, ".yml")[pattern, 1] }.uniq.sort
  end

  def entries(group, locale)
    data = YAML.safe_load_file(Rails.root.join("config/locales/#{group}.#{locale}.yml"), aliases: true, permitted_classes: [Symbol]) || {}
    flatten(data.fetch(locale, {}) || {})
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

  test "every locale group has a file for every supported language" do
    self.class.groups.each do |group|
      missing = LOCALES.reject { |locale| File.exist?(Rails.root.join("config/locales/#{group}.#{locale}.yml")) }
      assert_empty missing, "#{group} has no file for #{missing.join(", ")}"
    end
  end

  self.groups.each do |group|
    test "#{group}: every English key is translated in every language, with the same variables" do
      english = entries(group, "en")
      (LOCALES - ["en"]).each do |locale|
        translated = entries(group, locale)
        missing = english.keys - translated.keys
        assert_empty missing, "#{group}.#{locale} is missing #{missing.first(10).join(", ")}"
        english.each do |key, value|
          next unless translated.key?(key)
          other = translated[key]
          assert other.present?, "#{group}.#{locale}: #{key} is empty"
          next unless value.is_a?(String) || value.is_a?(Hash)
          extra = variables(other) - variables(value)
          assert_empty extra, "#{group}.#{locale}: #{key} uses %{#{extra.to_a.join("}, %{")}} which English does not pass"
          dropped = variables(value) - variables(other) - ["count"]
          assert_empty dropped, "#{group}.#{locale}: #{key} drops %{#{dropped.to_a.join("}, %{")}}"
        end
      end
    end
  end

  STRICT_GROUPS.each do |group|
    test "#{group}: exactly the English keys in every language, and nothing left in English" do
      english = entries(group, "en")
      (LOCALES - ["en"]).each do |locale|
        translated = entries(group, locale)
        assert_empty translated.keys - english.keys, "#{group}.#{locale} has keys English does not have"
        untranslated = english.select { |key, value| value.is_a?(String) && translated[key] == value && !value.match?(SAME_EVERYWHERE) }.keys
        untranslated -= INTENTIONALLY_ENGLISH.select { |_, locales| locales.include?(locale) }.keys
        assert_empty untranslated, "#{group}.#{locale} still in English: #{untranslated.first(10).join(", ")}"
      end
    end
  end

  test "Fixed Assets keys used by the code exist in every language" do
    used = Dir[Rails.root.join("app/{views/finance/fixed_assets,controllers/finance,services/finance/fixed_assets,models/finance,helpers}/**/*.{rb,erb}")]
      .flat_map { |path| File.read(path).scan(/["'](billie\.fixed_assets\.[a-z_.]+[a-z_])["']/).flatten }.uniq
    assert_operator used.size, :>, 100
    LOCALES.each do |locale|
      # The raw stored value, without English fallback and without interpolation.
      missing = used.reject { |key| I18n.backend.send(:lookup, locale.to_sym, key).present? }
      assert_empty missing, "#{locale}: #{missing.join(", ")}"
    end
  end
end
