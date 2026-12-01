"""Localized copy and HTML/plain-text rendering for Identity API email.

Implements docs/design/TRANSACTIONAL_EMAIL.md (colors: docs/design/transactional-email-tokens.json, which a test
compares with TOKENS below). Plain string templates; every interpolated value goes through html.escape. No remote
images, no tracking, no codes in subjects or preheaders.
"""
from __future__ import annotations

from dataclasses import dataclass
from html import escape

SENDER_NAME = "BillieWeather"
SUPPORT_EMAIL = "support@billieweather.com"
SITE = "billieweather.com"

TOKENS: dict[str, dict[str, str]] = {
    "light": {
        "page_bg": "#F8F7FA", "card": "#FFFFFF", "muted_surface": "#F4F2F7", "border": "#E6E2EC",
        "text": "#24202B", "text_muted": "#6B6576", "header_bg": "#2C1938", "header_text": "#F1EAF6",
        "accent": "#E458A3", "button_bg": "#C2357F", "button_text": "#FFFFFF", "link": "#C2357F",
        "notice_bg": "#FDF4E1", "notice_text": "#8A5A00", "notice_border": "#F0DBAE",
    },
    "dark": {
        "page_bg": "#17131C", "card": "#211B28", "muted_surface": "#2A2332", "border": "#3A3144",
        "text": "#EDEAF1", "text_muted": "#A69FB2", "header_bg": "#1E1127", "header_text": "#F1EAF6",
        "accent": "#F07FBE", "button_bg": "#F07FBE", "button_text": "#17131C", "link": "#F07FBE",
        "notice_bg": "#352A14", "notice_text": "#E8B04A",
    },
}
FONT_STACK = ('-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", "PingFang SC", "PingFang TC", '
              '"Hiragino Sans", "Microsoft YaHei", "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans CJK SC", sans-serif')
MONO_STACK = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace'

# --- localized copy -------------------------------------------------------------------------

COPY: dict[str, dict[str, str]] = {
    "en": {
        "code_subject": "Verify your BillieWeather email",
        "code_heading": "Verify your email",
        "code_preheader": "Finish creating your BillieWeather account. The code expires in {minutes} minutes.",
        "code_intro": "Enter this code in the BillieWeather app to finish creating your account:",
        "code_expiry": "The code expires in {minutes} minutes.",
        "code_ignore": "If you did not try to create a BillieWeather account, you can ignore this email; no account is created without the code.",
        "exists_subject": "You already have a BillieWeather account",
        "exists_heading": "You already have an account",
        "exists_preheader": "Sign in with your password, or reset it if you forgot it.",
        "exists_intro": "Someone (hopefully you) tried to create a BillieWeather account with this email address, but an account already exists.",
        "exists_signin": "Sign in with your password in the app. If you forgot it, use \"Forgot your password?\" on the sign-in screen.",
        "exists_ignore": "If this wasn't you, you can ignore this email. Nothing about your account has changed.",
        "footer_reason": "You're receiving this because of activity on your BillieWeather account.",
    },
    "zh-CN": {
        "code_subject": "验证你的 BillieWeather 邮箱",
        "code_heading": "验证你的邮箱",
        "code_preheader": "完成 BillieWeather 账户注册。验证码将在 {minutes} 分钟后失效。",
        "code_intro": "请在 BillieWeather 应用中输入以下验证码以完成注册：",
        "code_expiry": "验证码将在 {minutes} 分钟后失效。",
        "code_ignore": "如果这不是你本人的操作，请忽略此邮件；没有验证码就不会创建账户。",
        "exists_subject": "你已经有 BillieWeather 账户了",
        "exists_heading": "你已经有账户了",
        "exists_preheader": "请用密码登录；如果忘记密码，可以重设。",
        "exists_intro": "有人（希望是你）尝试用此邮箱注册 BillieWeather，但这个邮箱已经有账户。",
        "exists_signin": "请在应用中用密码登录。如果忘记密码，请在登录页点击“忘记密码？”。",
        "exists_ignore": "如果这不是你本人的操作，请忽略此邮件，你的账户没有任何变化。",
        "footer_reason": "你收到这封邮件，是因为你的 BillieWeather 账户有相关活动。",
    },
    "zh-TW": {
        "code_subject": "驗證你的 BillieWeather 信箱",
        "code_heading": "驗證你的信箱",
        "code_preheader": "完成 BillieWeather 帳戶註冊。驗證碼將在 {minutes} 分鐘後失效。",
        "code_intro": "請在 BillieWeather 應用程式中輸入以下驗證碼以完成註冊：",
        "code_expiry": "驗證碼將在 {minutes} 分鐘後失效。",
        "code_ignore": "如果這不是你本人的操作，請忽略此郵件；沒有驗證碼就不會建立帳戶。",
        "exists_subject": "你已經有 BillieWeather 帳戶了",
        "exists_heading": "你已經有帳戶了",
        "exists_preheader": "請用密碼登入；如果忘記密碼，可以重設。",
        "exists_intro": "有人（希望是你）嘗試用此信箱註冊 BillieWeather，但這個信箱已經有帳戶。",
        "exists_signin": "請在應用程式中用密碼登入。如果忘記密碼，請在登入頁點選「忘記密碼？」。",
        "exists_ignore": "如果這不是你本人的操作，請忽略此郵件，你的帳戶沒有任何變化。",
        "footer_reason": "你收到這封郵件，是因為你的 BillieWeather 帳戶有相關活動。",
    },
    "ja": {
        "code_subject": "BillieWeather のメールアドレスを確認してください",
        "code_heading": "メールアドレスの確認",
        "code_preheader": "BillieWeather アカウントの作成を完了してください。コードの有効期限は {minutes} 分です。",
        "code_intro": "BillieWeather アプリに次のコードを入力して、アカウント作成を完了してください。",
        "code_expiry": "このコードの有効期限は {minutes} 分です。",
        "code_ignore": "お心当たりがない場合はこのメールを無視してください。コードがなければアカウントは作成されません。",
        "exists_subject": "BillieWeather アカウントはすでに登録されています",
        "exists_heading": "アカウントはすでに登録されています",
        "exists_preheader": "パスワードでログインしてください。お忘れの場合は再設定できます。",
        "exists_intro": "このメールアドレスで BillieWeather アカウントの作成が試みられましたが、すでにアカウントが存在します。",
        "exists_signin": "アプリでパスワードを使ってログインしてください。パスワードをお忘れの場合は、ログイン画面の「パスワードをお忘れですか？」をご利用ください。",
        "exists_ignore": "お心当たりがない場合はこのメールを無視してください。アカウントには何も変更されていません。",
        "footer_reason": "BillieWeather アカウントでの操作があったため、このメールをお送りしています。",
    },
    "ko": {
        "code_subject": "BillieWeather 이메일을 인증하세요",
        "code_heading": "이메일 인증",
        "code_preheader": "BillieWeather 계정 만들기를 완료하세요. 코드는 {minutes}분 후에 만료됩니다.",
        "code_intro": "BillieWeather 앱에 다음 코드를 입력해 계정 만들기를 완료하세요.",
        "code_expiry": "코드는 {minutes}분 후에 만료됩니다.",
        "code_ignore": "본인이 요청하지 않았다면 이 이메일을 무시하세요. 코드 없이는 계정이 만들어지지 않습니다.",
        "exists_subject": "이미 BillieWeather 계정이 있습니다",
        "exists_heading": "이미 계정이 있습니다",
        "exists_preheader": "비밀번호로 로그인하세요. 잊으셨다면 재설정할 수 있습니다.",
        "exists_intro": "누군가(본인이길 바랍니다) 이 이메일 주소로 BillieWeather 계정을 만들려고 했지만, 이미 계정이 있습니다.",
        "exists_signin": "앱에서 비밀번호로 로그인하세요. 비밀번호를 잊으셨다면 로그인 화면의 \"비밀번호를 잊으셨나요?\"를 사용하세요.",
        "exists_ignore": "본인이 아니라면 이 이메일을 무시하세요. 계정에는 아무 변화도 없습니다.",
        "footer_reason": "BillieWeather 계정에서 활동이 있어 이 이메일을 보내 드립니다.",
    },
    "es": {
        "code_subject": "Verifica tu correo de BillieWeather",
        "code_heading": "Verifica tu correo",
        "code_preheader": "Termina de crear tu cuenta de BillieWeather. El código caduca en {minutes} minutos.",
        "code_intro": "Introduce este código en la aplicación BillieWeather para terminar de crear tu cuenta:",
        "code_expiry": "El código caduca en {minutes} minutos.",
        "code_ignore": "Si no intentaste crear una cuenta de BillieWeather, ignora este correo; sin el código no se crea ninguna cuenta.",
        "exists_subject": "Ya tienes una cuenta de BillieWeather",
        "exists_heading": "Ya tienes una cuenta",
        "exists_preheader": "Inicia sesión con tu contraseña o restablécela si la olvidaste.",
        "exists_intro": "Alguien (esperamos que tú) intentó crear una cuenta de BillieWeather con este correo, pero ya existe una cuenta.",
        "exists_signin": "Inicia sesión con tu contraseña en la aplicación. Si la olvidaste, usa \"¿Olvidaste tu contraseña?\" en la pantalla de inicio de sesión.",
        "exists_ignore": "Si no fuiste tú, ignora este correo. Tu cuenta no ha cambiado.",
        "footer_reason": "Recibes este correo por actividad en tu cuenta de BillieWeather.",
    },
}


def resolve_locale(locale: str | None) -> str:
    return locale if locale in COPY else "en"


def format_code(code: str) -> str:
    return f"{code[:4]}-{code[4:]}"


@dataclass(frozen=True)
class Rendered:
    subject: str
    text: str
    html: str


def signup_code(code: str, minutes: int, locale: str | None) -> Rendered:
    lang = resolve_locale(locale)
    copy = COPY[lang]
    shown = format_code(code)
    expiry = copy["code_expiry"].format(minutes=minutes)
    text = _text([copy["code_intro"], f"    {shown}", expiry, copy["code_ignore"]])
    blocks = [_paragraph(copy["code_intro"]), _code_box(shown), _paragraph(expiry), _muted(copy["code_ignore"])]
    html = _layout(lang, copy["code_subject"], copy["code_preheader"].format(minutes=minutes), copy["code_heading"],
                   blocks, copy["footer_reason"])
    return Rendered(subject=copy["code_subject"], text=text, html=html)


def existing_account(locale: str | None) -> Rendered:
    lang = resolve_locale(locale)
    copy = COPY[lang]
    text = _text([copy["exists_intro"], copy["exists_signin"], copy["exists_ignore"]])
    blocks = [_paragraph(copy["exists_intro"]), _paragraph(copy["exists_signin"]), _muted(copy["exists_ignore"])]
    html = _layout(lang, copy["exists_subject"], copy["exists_preheader"], copy["exists_heading"], blocks,
                   copy["footer_reason"])
    return Rendered(subject=copy["exists_subject"], text=text, html=html)


# --- rendering ------------------------------------------------------------------------------

def _text(paragraphs: list[str]) -> str:
    return "\n\n".join(paragraphs) + f"\n\n-- \n{SENDER_NAME}\n{SUPPORT_EMAIL}\n"


_L, _D = TOKENS["light"], TOKENS["dark"]


def _paragraph(value: str) -> str:
    return (f'<p class="bw-text" style="margin:0 0 16px 0;font-size:15px;line-height:22px;color:{_L["text"]};">'
            f'{escape(value)}</p>')


def _muted(value: str) -> str:
    return (f'<p class="bw-muted" style="margin:0 0 16px 0;font-size:13px;line-height:20px;color:{_L["text_muted"]};">'
            f'{escape(value)}</p>')


def _code_box(code: str) -> str:
    return (
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 16px 0;">'
        f'<tr><td class="bw-code" align="center" style="background-color:{_L["muted_surface"]};border-radius:8px;'
        f'padding:16px 12px;font-family:{escape(MONO_STACK)};font-size:28px;line-height:36px;font-weight:700;'
        f'letter-spacing:6px;color:{_L["text"]};">{escape(code)}</td></tr></table>'
    )


def _style() -> str:
    dark = (
        f".bw-bg{{background-color:{_D['page_bg']} !important;}}"
        f".bw-card{{background-color:{_D['card']} !important;border-color:{_D['border']} !important;}}"
        f".bw-header{{background-color:{_D['header_bg']} !important;color:{_D['header_text']} !important;}}"
        f".bw-accent{{color:{_D['accent']} !important;}}"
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


def _layout(lang: str, title: str, preheader: str, heading: str, blocks: list[str], footer_reason: str) -> str:
    font = escape(FONT_STACK)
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
<tr><td class="bw-header" style="background-color:{_L['header_bg']};color:{_L['header_text']};padding:20px 28px;border-radius:12px 12px 0 0;font-family:{font};font-size:18px;line-height:24px;font-weight:600;"><span class="bw-accent" style="color:{_L['accent']};">&#9679;</span>&nbsp;Billie<span style="font-weight:400;">Weather</span></td></tr>
<tr><td class="bw-body" style="padding:28px;font-family:{font};">
<h1 class="bw-text" style="margin:0 0 16px 0;font-size:22px;line-height:30px;font-weight:600;color:{_L['text']};">{escape(heading)}</h1>
{''.join(blocks)}
</td></tr>
</table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;">
<tr><td class="bw-muted" align="center" style="padding:16px 28px;font-family:{font};font-size:12px;line-height:18px;color:{_L['text_muted']};">
{escape(SENDER_NAME)} &middot; <a class="bw-link" href="https://{escape(SITE)}" style="color:{_L['link']};text-decoration:none;">{escape(SITE)}</a> &middot; <a class="bw-link" href="mailto:{escape(SUPPORT_EMAIL)}" style="color:{_L['link']};text-decoration:none;">{escape(SUPPORT_EMAIL)}</a><br>
{escape(footer_reason)}
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>
"""
