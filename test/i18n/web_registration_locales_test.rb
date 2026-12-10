require "test_helper"

class WebRegistrationLocalesTest < ActiveSupport::TestCase
  LOCALES = %w[en es ja ko zh-CN zh-TW].freeze

  def keys(hash, prefix = "")
    hash.flat_map { |key, value| value.is_a?(Hash) ? keys(value, "#{prefix}#{key}.") : ["#{prefix}#{key}"] }
  end

  test "all six languages have the same sign-up and verification strings, none blank" do
    file = YAML.load_file(Rails.root.join("config/locales/billie_web_registration.yml"))
    assert_equal LOCALES.sort, file.keys.sort
    english = keys(file["en"]).sort
    LOCALES.each do |locale|
      strings = file[locale]["billie"]["web_registration"]
      assert_equal english, keys(file[locale]).sort, locale
      keys(strings).each { |key| assert strings.dig(*key.split(".")).to_s.strip.present?, "#{locale}.#{key}" }
      assert_includes strings.dig("signup", "legal_html"), "%{terms}"
      assert_includes strings.dig("signup", "legal_html"), "%{privacy}"
      assert_nil strings["code"], "#{locale}: the old stand-alone code screen is gone; code strings live under check/verify"
      %w[code_started code_started_unknown].each { |key| assert_includes strings.dig("verify", key), "%{time}", "#{locale}.#{key}" }
      assert_includes strings.dig("verify", "code_started"), "%{device}", locale
      assert_includes strings.dig("verify", "device_on"), "%{app}", locale
      assert_includes strings.dig("verify", "device_on"), "%{os}", locale
      assert_includes strings.dig("check", "code_wrong"), "%{count}", locale
    end
  end
end
