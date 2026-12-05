require "test_helper"

# Stage F (F5): Settings › About links the third-party notices of the OCR and PDF components the browser reader
# (/finance-ocr) and the apps ship, in every language, at a path the website serves (public/ocr is a symlink to
# clients/universal/public/ocr/THIRD_PARTY_NOTICES.txt, the one copy of the text).
class OcrNoticesTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  setup { @user = create(:onboarded_user) }

  test "Settings About links the open-source licences in every language" do
    sign_in @user
    {"en" => "Open-source licences", "es" => "Licencias de código abierto", "ja" => "オープンソースライセンス",
     "ko" => "오픈 소스 라이선스", "zh-CN" => "开源许可", "zh-TW" => "開源授權"}.each do |locale, label|
      get finance_settings_category_path("account"), params: {locale: locale}
      assert_response :success
      assert_select "#settings-about a[href='/ocr/THIRD_PARTY_NOTICES.txt'][rel='noopener']", text: label
    end
  end

  test "the website serves the notices file the link points to" do
    path = Rails.root.join("public/ocr/THIRD_PARTY_NOTICES.txt")
    assert File.symlink?(path), "public/ocr/THIRD_PARTY_NOTICES.txt should link to the client's copy"
    assert_equal Rails.root.join("clients/universal/public/ocr/THIRD_PARTY_NOTICES.txt").realpath, path.realpath
    get "/ocr/THIRD_PARTY_NOTICES.txt"
    assert_response :success
    assert_includes response.body, "Third-party notices for on-device text recognition"
    assert_includes response.body, "wasm-feature-detect 1.10.0"
  end
end
