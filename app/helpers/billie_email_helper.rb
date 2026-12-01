# Building blocks for BillieWeather transactional email (docs/design/TRANSACTIONAL_EMAIL.md). Email clients ignore
# CSS variables and most <style> rules, so every color is inlined from TOKENS; the layout's <style> block only adds
# dark-mode and mobile overrides through the bw-* classes. TOKENS must match
# docs/design/transactional-email-tokens.json (test/mailers/billie_email_design_test.rb).
module BillieEmailHelper
  TOKENS = {
    light: {
      page_bg: "#F8F7FA", card: "#FFFFFF", muted_surface: "#F4F2F7", border: "#E6E2EC",
      text: "#24202B", text_muted: "#6B6576", header_bg: "#2C1938", header_text: "#F1EAF6",
      accent: "#E458A3", button_bg: "#C2357F", button_text: "#FFFFFF", link: "#C2357F",
      notice_bg: "#FDF4E1", notice_text: "#8A5A00", notice_border: "#F0DBAE"
    },
    dark: {
      page_bg: "#17131C", card: "#211B28", muted_surface: "#2A2332", border: "#3A3144",
      text: "#EDEAF1", text_muted: "#A69FB2", header_bg: "#1E1127", header_text: "#F1EAF6",
      accent: "#F07FBE", button_bg: "#F07FBE", button_text: "#17131C", link: "#F07FBE",
      notice_bg: "#352A14", notice_text: "#E8B04A"
    }
  }.freeze
  FONT_STACK = %(-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", "PingFang SC", "PingFang TC", "Hiragino Sans", "Microsoft YaHei", "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans CJK SC", sans-serif)
  MONO_STACK = %(ui-monospace, "SF Mono", Menlo, Consolas, monospace)
  SUPPORT_EMAIL = "support@billieweather.com"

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
