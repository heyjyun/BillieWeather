# Building blocks for BillieWeather transactional email (docs/design/TRANSACTIONAL_EMAIL.md). Email clients ignore
# CSS variables and most <style> rules, so every color is inlined from TOKENS; the layout's <style> block only adds
# dark-mode and mobile overrides through the bw-* classes. TOKENS must match
# docs/design/transactional-email-tokens.json (test/mailers/billie_email_design_test.rb).
module BillieEmailHelper
  TOKENS = {
    light: {
      page_bg: "#F7F7F5", card: "#FFFFFF", muted_surface: "#F0F0ED", border: "#E4E5E0",
      text: "#202020", text_muted: "#666963", header_bg: "#FFFFFF", header_text: "#202020",
      accent: "#F7D34D", button_bg: "#F7D34D", button_text: "#202020", link: "#765B08",
      notice_bg: "#FCF1DE", notice_text: "#8A570B", notice_border: "#EFD9AE"
    },
    dark: {
      page_bg: "#1C1E21", card: "#25282C", muted_surface: "#303338", border: "#383C41",
      text: "#F3F3F3", text_muted: "#A8ADB3", header_bg: "#212327", header_text: "#F3F3F3",
      accent: "#F7D34D", button_bg: "#F7D34D", button_text: "#202020", link: "#F7D34D",
      notice_bg: "#3E3120", notice_text: "#E3A646"
    }
  }.freeze
  FONT_STACK = %(-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", "PingFang SC", "PingFang TC", "Hiragino Sans", "Microsoft YaHei", "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans CJK SC", sans-serif)
  MONO_STACK = %(ui-monospace, "SF Mono", Menlo, Consolas, monospace)
  SUPPORT_EMAIL = "support@billieweather.com"
  # The brand sun as a static, versioned PNG (2x of its 28 px slot) rendered by clients/universal/scripts/generate-icons.mjs.
  # Same URL for every recipient and no query string, so it cannot track; a client that blocks images still shows the
  # Sunshine Yellow tile behind it. Production URL in every environment, because mail is read outside the network.
  BRAND_MARK_URL = "https://billieweather.com/email/billie-mark-v1.png"

  def bw_color(name) = TOKENS[:light].fetch(name)

  def bw_heading(text)
    tag.h1(text, class: "bw-text", style: "margin:0 0 16px;font-size:22px;line-height:28px;font-weight:600;color:#{bw_color(:text)};")
  end

  def bw_paragraph(text, muted: false)
    style = muted ? "margin:0 0 16px;font-size:13px;line-height:20px;color:#{bw_color(:text_muted)};" : "margin:0 0 16px;font-size:15px;line-height:22px;color:#{bw_color(:text)};"
    tag.p(text, class: muted ? "bw-muted" : "bw-text", style: style)
  end

  # Label/value rows (when, device, approximate location) on a muted surface.
  def bw_details(rows)
    tag.table(role: "presentation", width: "100%", border: 0, cellspacing: 0, cellpadding: 0, class: "bw-code", style: "margin:0 0 20px;border-radius:8px;background-color:#{bw_color(:muted_surface)};") do
      safe_join(rows.map do |label, value|
        tag.tr do
          safe_join([
            tag.td(label, class: "bw-muted", style: "padding:10px 0 10px 16px;width:35%;font-size:13px;line-height:20px;color:#{bw_color(:text_muted)};vertical-align:top;"),
            tag.td(value, class: "bw-text", style: "padding:10px 16px 10px 8px;font-size:14px;line-height:20px;color:#{bw_color(:text)};")
          ])
        end
      end)
    end
  end

  # A bulletproof button (a padded link inside a colored cell, so Outlook keeps its shape), followed by the raw
  # URL for clients that strip buttons.
  def bw_button(label, url)
    link = link_to(label, url, class: "bw-btn", target: "_blank", rel: "noopener",
      style: "display:inline-block;padding:13px 24px;font-family:#{FONT_STACK};font-size:15px;font-weight:600;line-height:18px;color:#{bw_color(:button_text)};text-decoration:none;border-radius:8px;")
    button = tag.table(role: "presentation", border: 0, cellspacing: 0, cellpadding: 0, style: "margin:8px 0 16px;") do
      tag.tr { tag.td(link, class: "bw-btn-cell", bgcolor: bw_color(:button_bg), style: "border-radius:8px;background-color:#{bw_color(:button_bg)};min-height:44px;") }
    end
    fallback = tag.p(class: "bw-muted", style: "margin:0 0 20px;font-size:13px;line-height:20px;color:#{bw_color(:text_muted)};word-break:break-all;") do
      safe_join([t("billie.account_mail.button_fallback"), tag.br, link_to(url, url, class: "bw-link", style: "color:#{bw_color(:link)};text-decoration:underline;")])
    end
    safe_join([button, fallback])
  end

  # The warning box on security notices: what to do if the change wasn't the person's.
  def bw_security_notice(text, reset_url:)
    links = t("billie.account_mail.notice.actions_html",
      reset: link_to(t("billie.account_mail.notice.reset"), reset_url, class: "bw-notice-link", style: "color:#{bw_color(:notice_text)};font-weight:600;text-decoration:underline;"),
      support: mail_to(SUPPORT_EMAIL, SUPPORT_EMAIL, class: "bw-notice-link", style: "color:#{bw_color(:notice_text)};font-weight:600;text-decoration:underline;"))
    tag.table(role: "presentation", width: "100%", border: 0, cellspacing: 0, cellpadding: 0, style: "margin:4px 0 20px;") do
      tag.tr do
        tag.td(class: "bw-notice", style: "padding:14px 16px;border-radius:8px;border:1px solid #{bw_color(:notice_border)};background-color:#{bw_color(:notice_bg)};color:#{bw_color(:notice_text)};font-size:14px;line-height:21px;") do
          safe_join([tag.strong(t("billie.account_mail.notice.title")), tag.br, text, tag.br, links])
        end
      end
    end
  end

  def bw_security_notice_text(text, reset_url:)
    [t("billie.account_mail.notice.title"), text,
      "#{t("billie.account_mail.notice.reset")}: #{reset_url}",
      "#{t("billie.account_mail.notice.support")}: #{SUPPORT_EMAIL}"].join("\n")
  end
end
