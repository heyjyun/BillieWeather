"""Localized copy and HTML/plain-text rendering for Identity API email.

Implements docs/design/TRANSACTIONAL_EMAIL.md (colors: docs/design/transactional-email-tokens.json, which a test
compares with TOKENS below). Plain string templates; every interpolated value goes through html.escape. The only
image is the static brand mark (BRAND_MARK_URL: one URL for everyone, no query string, so no tracking); no tokens in
subjects or preheaders.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime
from html import escape

SENDER_NAME = "BillieWeather"
SUPPORT_EMAIL = "support@billieweather.com"
SITE = "billieweather.com"
SITE_URL = "https://billieweather.com"  # legal pages always link to the published Production site
# The brand sun PNG (clients/universal/scripts/generate-icons.mjs) on the Sunshine Yellow tile; with images blocked the
# yellow tile remains. Shared with Rails through docs/design/transactional-email-tokens.json.
BRAND_MARK_URL = f"{SITE_URL}/email/billie-mark-v1.png"

TOKENS: dict[str, dict[str, str]] = {
    "light": {
        "page_bg": "#F7F7F5", "card": "#FFFFFF", "muted_surface": "#F0F0ED", "border": "#E4E5E0",
        "text": "#202020", "text_muted": "#666963", "header_bg": "#FFFFFF", "header_text": "#202020",
        "accent": "#F7D34D", "button_bg": "#F7D34D", "button_text": "#202020", "link": "#765B08",
        "notice_bg": "#FCF1DE", "notice_text": "#8A570B", "notice_border": "#EFD9AE",
    },
    "dark": {
        "page_bg": "#1C1E21", "card": "#25282C", "muted_surface": "#303338", "border": "#383C41",
        "text": "#F3F3F3", "text_muted": "#A8ADB3", "header_bg": "#212327", "header_text": "#F3F3F3",
        "accent": "#F7D34D", "button_bg": "#F7D34D", "button_text": "#202020", "link": "#F7D34D",
        "notice_bg": "#3E3120", "notice_text": "#E3A646",
    },
}
FONT_STACK = ('-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", "PingFang SC", "PingFang TC", '
              '"Hiragino Sans", "Microsoft YaHei", "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans CJK SC", sans-serif')
MONO_STACK = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace'

# --- localized copy -------------------------------------------------------------------------

COPY: dict[str, dict[str, str]] = {
    "en": {
        "link_subject": "Verify your email · BillieWeather",
        "link_preheader": "Activate your BillieWeather account with one click.",
        "link_heading": "Welcome to BillieWeather.",
        "link_tagline": "Your financial future starts here.",
        "link_intro": "Confirm your email address to activate your account and start managing your finances with BillieWeather.",
        "link_button": "Verify email & get started",
        "link_expiry": "For your security, this link expires in {hours} hours and can only be used once.",
        "link_fallback": "If the button doesn't work, copy and paste this link into your browser:",
        "link_ignore": "If you didn't create a BillieWeather account, you can safely ignore this email.",
        "footer_tagline": "BillieWeather · Your finances, made clearer.",
        "footer_privacy": "Privacy Policy",
        "footer_terms": "Terms of Service",
        "footer_support": "Support",
        "exists_subject": "You already have a BillieWeather account",
        "exists_heading": "You already have an account",
        "exists_preheader": "Sign in with your password, or reset it if you forgot it.",
        "exists_intro": "Someone (hopefully you) tried to create a BillieWeather account with this email address, but an account already exists.",
        "exists_signin": "Sign in with your password in the app. If you forgot it, use \"Forgot your password?\" on the sign-in screen.",
        "exists_ignore": "If this wasn't you, you can ignore this email. Nothing about your account has changed.",
    },
    "zh-CN": {
        "link_subject": "验证你的邮箱 · BillieWeather",
        "link_preheader": "一键激活你的 BillieWeather 账户。",
        "link_heading": "欢迎来到 BillieWeather。",
        "link_tagline": "你的财务未来，从这里开始。",
        "link_intro": "请确认你的邮箱地址，激活账户，开始用 BillieWeather 管理你的财务。",
        "link_button": "验证邮箱并开始使用",
        "link_expiry": "为了你的安全，此链接将在 {hours} 小时后失效，且只能使用一次。",
        "link_fallback": "如果按钮无法使用，请将以下链接复制到浏览器中打开：",
        "link_ignore": "如果你没有注册 BillieWeather 账户，可以放心忽略这封邮件。",
        "footer_tagline": "BillieWeather · 让你的财务更清晰。",
        "footer_privacy": "隐私政策",
        "footer_terms": "服务条款",
        "footer_support": "支持",
        "exists_subject": "你已经有 BillieWeather 账户了",
        "exists_heading": "你已经有账户了",
        "exists_preheader": "请用密码登录；如果忘记密码，可以重设。",
        "exists_intro": "有人（希望是你）尝试用此邮箱注册 BillieWeather，但这个邮箱已经有账户。",
        "exists_signin": "请在应用中用密码登录。如果忘记密码，请在登录页点击“忘记密码？”。",
        "exists_ignore": "如果这不是你本人的操作，请忽略此邮件，你的账户没有任何变化。",
    },
    "zh-TW": {
        "link_subject": "驗證你的信箱 · BillieWeather",
        "link_preheader": "一鍵啟用你的 BillieWeather 帳戶。",
        "link_heading": "歡迎來到 BillieWeather。",
        "link_tagline": "你的財務未來，從這裡開始。",
        "link_intro": "請確認你的電子郵件地址，啟用帳戶，開始用 BillieWeather 管理你的財務。",
        "link_button": "驗證信箱並開始使用",
        "link_expiry": "為了你的安全，此連結將在 {hours} 小時後失效，且只能使用一次。",
        "link_fallback": "如果按鈕無法使用，請將以下連結複製到瀏覽器中開啟：",
        "link_ignore": "如果你沒有註冊 BillieWeather 帳戶，可以放心忽略這封郵件。",
        "footer_tagline": "BillieWeather · 讓你的財務更清晰。",
        "footer_privacy": "隱私權政策",
        "footer_terms": "服務條款",
        "footer_support": "支援",
        "exists_subject": "你已經有 BillieWeather 帳戶了",
        "exists_heading": "你已經有帳戶了",
        "exists_preheader": "請用密碼登入；如果忘記密碼，可以重設。",
        "exists_intro": "有人（希望是你）嘗試用此信箱註冊 BillieWeather，但這個信箱已經有帳戶。",
        "exists_signin": "請在應用程式中用密碼登入。如果忘記密碼，請在登入頁點選「忘記密碼？」。",
        "exists_ignore": "如果這不是你本人的操作，請忽略此郵件，你的帳戶沒有任何變化。",
    },
    "ja": {
        "link_subject": "メールアドレスの確認 · BillieWeather",
        "link_preheader": "ワンクリックで BillieWeather アカウントを有効にできます。",
        "link_heading": "BillieWeather へようこそ。",
        "link_tagline": "あなたの財務の未来は、ここから始まります。",
        "link_intro": "メールアドレスを確認してアカウントを有効にし、BillieWeather でお金の管理を始めましょう。",
        "link_button": "メールを確認して始める",
        "link_expiry": "セキュリティのため、このリンクの有効期限は {hours} 時間で、一度しか使用できません。",
        "link_fallback": "ボタンが機能しない場合は、次のリンクをコピーしてブラウザに貼り付けてください：",
        "link_ignore": "BillieWeather アカウントを作成した覚えがない場合は、このメールを無視してください。",
        "footer_tagline": "BillieWeather · お金のことを、もっと明快に。",
        "footer_privacy": "プライバシーポリシー",
        "footer_terms": "利用規約",
        "footer_support": "サポート",
        "exists_subject": "BillieWeather アカウントはすでに登録されています",
        "exists_heading": "アカウントはすでに登録されています",
        "exists_preheader": "パスワードでログインしてください。お忘れの場合は再設定できます。",
        "exists_intro": "このメールアドレスで BillieWeather アカウントの作成が試みられましたが、すでにアカウントが存在します。",
        "exists_signin": "アプリでパスワードを使ってログインしてください。パスワードをお忘れの場合は、ログイン画面の「パスワードをお忘れですか？」をご利用ください。",
        "exists_ignore": "お心当たりがない場合はこのメールを無視してください。アカウントには何も変更されていません。",
    },
    "ko": {
        "link_subject": "이메일 인증 · BillieWeather",
        "link_preheader": "클릭 한 번으로 BillieWeather 계정을 활성화하세요.",
        "link_heading": "BillieWeather에 오신 것을 환영합니다.",
        "link_tagline": "당신의 재정적 미래가 여기서 시작됩니다.",
        "link_intro": "이메일 주소를 확인해 계정을 활성화하고 BillieWeather로 재정 관리를 시작하세요.",
        "link_button": "이메일 인증하고 시작하기",
        "link_expiry": "보안을 위해 이 링크는 {hours}시간 후에 만료되며 한 번만 사용할 수 있습니다.",
        "link_fallback": "버튼이 작동하지 않으면 아래 링크를 복사해 브라우저에 붙여 넣으세요:",
        "link_ignore": "BillieWeather 계정을 만들지 않았다면 이 이메일은 무시하셔도 됩니다.",
        "footer_tagline": "BillieWeather · 더 명확한 재정 관리.",
        "footer_privacy": "개인정보 처리방침",
        "footer_terms": "서비스 약관",
        "footer_support": "지원",
        "exists_subject": "이미 BillieWeather 계정이 있습니다",
        "exists_heading": "이미 계정이 있습니다",
        "exists_preheader": "비밀번호로 로그인하세요. 잊으셨다면 재설정할 수 있습니다.",
        "exists_intro": "누군가(본인이길 바랍니다) 이 이메일 주소로 BillieWeather 계정을 만들려고 했지만, 이미 계정이 있습니다.",
        "exists_signin": "앱에서 비밀번호로 로그인하세요. 비밀번호를 잊으셨다면 로그인 화면의 \"비밀번호를 잊으셨나요?\"를 사용하세요.",
        "exists_ignore": "본인이 아니라면 이 이메일을 무시하세요. 계정에는 아무 변화도 없습니다.",
    },
    "es": {
        "link_subject": "Verifica tu correo · BillieWeather",
        "link_preheader": "Activa tu cuenta de BillieWeather con un solo clic.",
        "link_heading": "Te damos la bienvenida a BillieWeather.",
        "link_tagline": "Tu futuro financiero empieza aquí.",
        "link_intro": "Confirma tu dirección de correo para activar tu cuenta y empezar a gestionar tus finanzas con BillieWeather.",
        "link_button": "Verificar correo y empezar",
        "link_expiry": "Por tu seguridad, este enlace caduca en {hours} horas y solo puede usarse una vez.",
        "link_fallback": "Si el botón no funciona, copia y pega este enlace en tu navegador:",
        "link_ignore": "Si no creaste una cuenta de BillieWeather, puedes ignorar este correo.",
        "footer_tagline": "BillieWeather · Tus finanzas, más claras.",
        "footer_privacy": "Política de privacidad",
        "footer_terms": "Términos del servicio",
        "footer_support": "Soporte",
        "exists_subject": "Ya tienes una cuenta de BillieWeather",
        "exists_heading": "Ya tienes una cuenta",
        "exists_preheader": "Inicia sesión con tu contraseña o restablécela si la olvidaste.",
        "exists_intro": "Alguien (esperamos que tú) intentó crear una cuenta de BillieWeather con este correo, pero ya existe una cuenta.",
        "exists_signin": "Inicia sesión con tu contraseña en la aplicación. Si la olvidaste, usa \"¿Olvidaste tu contraseña?\" en la pantalla de inicio de sesión.",
        "exists_ignore": "Si no fuiste tú, ignora este correo. Tu cuenta no ha cambiado.",
    },
}


def resolve_locale(locale: str | None) -> str:
    return locale if locale in COPY else "en"


@dataclass(frozen=True)
class Rendered:
    subject: str
    text: str
    html: str


def signup_link(url: str, hours: int, locale: str | None, year: int | None = None) -> Rendered:
    """One-click verification email. `url` carries the single-use token in its fragment."""
    lang = resolve_locale(locale)
    copy = COPY[lang]
    expiry = copy["link_expiry"].format(hours=hours)
    text = _text(lang, [copy["link_heading"], copy["link_tagline"], copy["link_intro"],
                        f"{copy['link_button']}:\n{url}", expiry, copy["link_ignore"]], year)
    blocks = [_lead(copy["link_tagline"]), _paragraph(copy["link_intro"]), _button(copy["link_button"], url),
              _paragraph(expiry), _muted(copy["link_fallback"]), _url_box(url), _muted(copy["link_ignore"])]
    html = _layout(lang, copy["link_subject"], copy["link_preheader"], copy["link_heading"], blocks, year)
    return Rendered(subject=copy["link_subject"], text=text, html=html)


def existing_account(locale: str | None, year: int | None = None) -> Rendered:
    lang = resolve_locale(locale)
    copy = COPY[lang]
    text = _text(lang, [copy["exists_intro"], copy["exists_signin"], copy["exists_ignore"]], year)
    blocks = [_paragraph(copy["exists_intro"]), _paragraph(copy["exists_signin"]), _muted(copy["exists_ignore"])]
    html = _layout(lang, copy["exists_subject"], copy["exists_preheader"], copy["exists_heading"], blocks, year)
    return Rendered(subject=copy["exists_subject"], text=text, html=html)


# --- rendering ------------------------------------------------------------------------------

def _year(year: int | None) -> int:
    return year or datetime.now(UTC).year


def _text(lang: str, paragraphs: list[str], year: int | None) -> str:
    copy = COPY[lang]
    footer = (f"{copy['footer_tagline']}\n{copy['footer_privacy']}: {SITE_URL}/privacy\n{copy['footer_terms']}: {SITE_URL}/terms\n"
              f"{copy['footer_support']}: {SUPPORT_EMAIL}\n\u00a9 {_year(year)} {SENDER_NAME}")
    return "\n\n".join(paragraphs) + f"\n\n-- \n{footer}\n"


_L, _D = TOKENS["light"], TOKENS["dark"]


def _paragraph(value: str) -> str:
    return (f'<p class="bw-text" style="margin:0 0 16px 0;font-size:15px;line-height:22px;color:{_L["text"]};">'
            f'{escape(value)}</p>')


def _muted(value: str) -> str:
    return (f'<p class="bw-muted" style="margin:0 0 16px 0;font-size:13px;line-height:20px;color:{_L["text_muted"]};">'
            f'{escape(value)}</p>')


def _lead(value: str) -> str:
    return (f'<p class="bw-muted" style="margin:-8px 0 20px 0;font-size:16px;line-height:24px;color:{_L["text_muted"]};">'
            f'{escape(value)}</p>')


def _button(label: str, url: str) -> str:
    # Bulletproof button: a padded table cell with a link, rendered by every major client (Outlook included).
    return (
        '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px 0;">'
        f'<tr><td class="bw-btn" align="center" bgcolor="{_L["button_bg"]}" style="border-radius:8px;background-color:{_L["button_bg"]};">'
        f'<a class="bw-btn" href="{escape(url)}" target="_blank" rel="noopener" style="display:inline-block;padding:14px 28px;'
        f'font-size:16px;line-height:20px;font-weight:600;color:{_L["button_text"]};text-decoration:none;border-radius:8px;'
        f'background-color:{_L["button_bg"]};">{escape(label)}</a></td></tr></table>'
    )


def _url_box(url: str) -> str:
    return (
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 16px 0;table-layout:fixed;">'
        f'<tr><td class="bw-code" style="background-color:{_L["muted_surface"]};border-radius:8px;padding:12px;'
        f'font-family:{escape(MONO_STACK)};font-size:12px;line-height:18px;word-break:break-all;color:{_L["text"]};">'
        f'<a class="bw-link" href="{escape(url)}" target="_blank" rel="noopener" style="color:{_L["link"]};text-decoration:underline;">'
        f'{escape(url)}</a></td></tr></table>'
    )


def _style() -> str:
    dark = (
        f".bw-bg{{background-color:{_D['page_bg']} !important;}}"
        f".bw-card{{background-color:{_D['card']} !important;border-color:{_D['border']} !important;}}"
        f".bw-header{{background-color:{_D['header_bg']} !important;color:{_D['header_text']} !important;border-color:{_D['border']} !important;}}"
        f".bw-accent{{background-color:{_D['accent']} !important;color:{_D['button_text']} !important;}}"
        f".bw-text{{color:{_D['text']} !important;}}"
        f".bw-muted{{color:{_D['text_muted']} !important;}}"
        f".bw-code{{background-color:{_D['muted_surface']} !important;color:{_D['text']} !important;}}"
        f".bw-link{{color:{_D['link']} !important;}}"
        f".bw-btn{{background-color:{_D['button_bg']} !important;color:{_D['button_text']} !important;}}"
        f".bw-notice{{background-color:{_D['notice_bg']} !important;color:{_D['notice_text']} !important;}}"
    )
    # Outlook.com rewrites colors itself and marks its dark mode with [data-ogsc]; repeat the rules there.
    ogsc = "".join("[data-ogsc] " + rule + "}" for rule in dark.split("}") if rule)
    return (
        ":root{color-scheme:light dark;supported-color-schemes:light dark;}"
        "body{margin:0;padding:0;-webkit-text-size-adjust:100%;}"
        "@media only screen and (max-width:600px){"
        ".bw-outer{padding:16px 8px !important;}.bw-body{padding:20px !important;}}"
        f"@media (prefers-color-scheme: dark){{{dark}}}"
        f"{ogsc}"
    )


def _layout(lang: str, title: str, preheader: str, heading: str, blocks: list[str], year: int | None) -> str:
    font = escape(FONT_STACK)
    copy = COPY[lang]
    link = f"color:{_L['link']};text-decoration:none;"
    return f"""<!DOCTYPE html>
<html lang="{escape(lang)}" xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="X-UA-Compatible" content="IE=edge">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>{escape(title)}</title>
<style>{_style()}</style>
</head>
<body class="bw-bg" style="margin:0;padding:0;background-color:{_L['page_bg']};">
<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all;font-size:1px;line-height:1px;color:{_L['page_bg']};">{escape(preheader)}</div>
<table role="presentation" class="bw-bg" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:{_L['page_bg']};">
<tr><td class="bw-outer" align="center" style="padding:32px 12px;">
<table role="presentation" class="bw-card" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;background-color:{_L['card']};border:1px solid {_L['border']};border-radius:12px;border-collapse:separate;overflow:hidden;">
<tr><td class="bw-header" style="background-color:{_L['header_bg']};color:{_L['header_text']};border-bottom:1px solid {_L['border']};padding:18px 28px;border-radius:12px 12px 0 0;font-family:{font};font-size:18px;line-height:28px;font-weight:700;"><span class="bw-accent" style="display:inline-block;width:28px;height:28px;line-height:28px;border-radius:7px;vertical-align:middle;background-color:{_L['accent']};"><img src="{BRAND_MARK_URL}" width="28" height="28" alt="" style="display:block;width:28px;height:28px;border:0;outline:none;text-decoration:none;"></span>&nbsp;&nbsp;<span style="vertical-align:middle;">BillieWeather</span></td></tr>
<tr><td class="bw-body" style="padding:28px;font-family:{font};">
<h1 class="bw-text" style="margin:0 0 16px 0;font-size:22px;line-height:30px;font-weight:600;color:{_L['text']};">{escape(heading)}</h1>
{''.join(blocks)}
</td></tr>
</table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;">
<tr><td class="bw-muted" align="center" style="padding:16px 28px;font-family:{font};font-size:12px;line-height:18px;color:{_L['text_muted']};">
{escape(copy['footer_tagline'])}<br>
<a class="bw-link" href="{SITE_URL}/privacy" style="{link}">{escape(copy['footer_privacy'])}</a> &middot; <a class="bw-link" href="{SITE_URL}/terms" style="{link}">{escape(copy['footer_terms'])}</a> &middot; <a class="bw-link" href="mailto:{escape(SUPPORT_EMAIL)}" style="{link}">{escape(copy['footer_support'])}</a><br>
&copy; {_year(year)} {escape(SENDER_NAME)}
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>
"""
