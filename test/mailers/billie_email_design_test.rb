require "test_helper"

# Rails email must look like the shared spec (docs/design/TRANSACTIONAL_EMAIL.md). The Identity API tests its own
# templates against the same JSON, so the two services cannot drift apart.
class BillieEmailDesignTest < ActionMailer::TestCase
  SPEC = JSON.parse(Rails.root.join("docs/design/transactional-email-tokens.json").read)

  test "the Rails tokens are the shared spec tokens" do
    %w[light dark].each do |scheme|
      assert_equal SPEC.fetch(scheme), BillieEmailHelper::TOKENS.fetch(scheme.to_sym).transform_keys(&:to_s), "#{scheme} tokens"
    end
    assert_equal SPEC.fetch("font_stack"), BillieEmailHelper::FONT_STACK
    assert_equal SPEC.fetch("mono_stack"), BillieEmailHelper::MONO_STACK
    assert_equal SPEC.fetch("support_email"), BillieEmailHelper::SUPPORT_EMAIL
    assert_equal SPEC.fetch("support_email"), I18n.t("application.support_email")
  end

  test "the brand colors are the design-token colors" do
    css = Rails.root.join("packages/design-tokens/dist/tokens.css")
    skip "design tokens are not built in this checkout" unless css.exist?
    tokens = css.read
    assert_includes tokens, "--bw-color-sidebar: #{SPEC.dig("light", "header_bg")}"
    assert_includes tokens, "--bw-color-accent: #{SPEC.dig("light", "accent")}"
    assert_includes tokens, "--bw-color-accent-strong: #{SPEC.dig("light", "button_bg")}"
  end

  test "rendered email uses every light token inline and every dark token in the dark-mode rules" do
    user = create(:onboarded_user, nickname: "Rainy")
    html = DeviseMailer.password_change(user).html_part.body.decoded + DeviseMailer.reset_password_instructions(user, "synthetic-token").html_part.body.decoded
    # muted_surface is the verification-code box, which only Identity API email shows.
    SPEC.fetch("light").except("muted_surface").each { |name, hex| assert_includes html, hex, "light #{name}" }
    dark_rules = html[/@media \(prefers-color-scheme: dark\)\s*\{.*?\n    \}/m]
    assert dark_rules, "a dark-mode block"
    SPEC.fetch("dark").except("header_text").each { |name, hex| assert_includes dark_rules, hex, "dark #{name}" }
    assert_includes html, "[data-ogsc]"
    palette = SPEC.values_at("light", "dark").flat_map(&:values).map(&:upcase)
    used = html.scan(/#[0-9A-Fa-f]{6}\b/).map(&:upcase).uniq
    assert_empty used - palette, "only spec colors"
  end
end
