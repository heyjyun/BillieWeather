require "test_helper"

class WebRegistrationLocalesTest < ActiveSupport::TestCase
  LOCALES = %w[en es ja ko zh-CN zh-TW].freeze

  def keys(hash, prefix = "")
    hash.flat_map { |key, value| value.is_a?(Hash) ? keys(value, "#{prefix}#{key}.") : ["#{prefix}#{key}"] }
  end

  test "all six languages have the same sign-up and verification strings, none blank, no typed-code leftovers" do
    file = YAML.load_file(Rails.root.join("config/locales/billie_web_registration.yml"))
    assert_equal LOCALES.sort, file.keys.sort
    english = keys(file["en"]).sort
    LOCALES.each do |locale|
      strings = file[locale]["billie"]["web_registration"]
      assert_equal english, keys(file[locale]).sort, locale
      keys(strings).each { |key| assert strings.dig(*key.split(".")).to_s.strip.present?, "#{locale}.#{key}" }
      assert_includes strings.dig("signup", "legal_html"), "%{terms}"
      assert_includes strings.dig("signup", "legal_html"), "%{privacy}"
      assert_nil strings["code"], "#{locale}: typed codes are retired"
    end
  end
end
