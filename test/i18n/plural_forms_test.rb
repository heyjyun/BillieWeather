require "test_helper"

# The app has no rails-i18n plural rules, so I18n's default (count == 1 -> :one, else :other) applies in every
# language. A plural hash without :one raises I18n::InvalidPluralizationData for count 1; use a plain string
# for a language with a single form, or provide both keys.
class PluralFormsTest < ActiveSupport::TestCase
  LOCALES = YAML.safe_load_file(Rails.root.join("config/locales/locales.yml"), aliases: true).fetch("locales").keys.freeze
  PLURAL_KEYS = %w[zero one two few many other].freeze
  # A map of names whose only key happens to be "other" (a label), not a plural.
  NOT_PLURALS = %w[billie.community.payment_methods].freeze

  def self.plural_hashes(node, path = [], found = [])
    return found unless node.is_a?(Hash)
    keys = node.keys.map(&:to_s)
    if keys.any? && keys.all? { |key| PLURAL_KEYS.include?(key) }
      found << [path.join("."), keys]
    else
      node.each { |key, value| plural_hashes(value, path + [key], found) }
    end
    found
  end

  test "an other-only plural hash raises for count 1 (why plain strings are required)" do
    I18n.backend.store_translations(:en, plural_probe: {other: "%{count} items"})
    assert_raises(I18n::InvalidPluralizationData) { I18n.t("plural_probe", count: 1, locale: :en) }
  end

  test "every plural hash in every locale file has one and other" do
    offenders = Dir[Rails.root.join("config/locales/**/*.yml")].flat_map do |path|
      data = YAML.safe_load_file(path, aliases: true, permitted_classes: [Symbol]) || {}
      self.class.plural_hashes(data).filter_map { |key, keys| "#{path.sub(Rails.root.to_s + "/", "")} #{key}: #{keys.join(",")}" unless NOT_PLURALS.any? { |name| key.end_with?(name) } || (keys.include?("one") && keys.include?("other")) }
    end
    assert_empty offenders
  end
end
