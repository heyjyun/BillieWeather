"""Identity API email design: shared tokens, both bodies, all six languages, the one-click link, escaping."""
import json
from datetime import datetime, timedelta, timezone
import re
from html import escape
from html.parser import HTMLParser
from pathlib import Path

import pytest

from identity_api import email_templates
from identity_api.email_templates import COPY, TOKENS, existing_account, signup_link
from identity_api.validation import LOCALES

TOKENS_JSON = Path(__file__).resolve().parents[3] / "docs" / "design" / "transactional-email-tokens.json"
URL = "https://billieweather.com/users/verify-email#token=AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE"
STARTED = datetime(2026, 11, 17, 14, 3, tzinfo=timezone(timedelta(hours=9)))  # 05:03 UTC
HEX = re.compile(r"#[0-9A-Fa-f]{6}\b")


def rendered_all():
    for locale in LOCALES:
        yield locale, signup_link(URL, 24, locale, 2026)
        yield locale, signup_link(URL, 24, locale, 2026, code="04827719", device="chrome/windows", started_at=STARTED)
        yield locale, existing_account(locale)


def test_copy_covers_exactly_the_site_languages_with_the_same_keys():
    assert set(COPY) == set(LOCALES)
    for locale in LOCALES:
        assert set(COPY[locale]) == set(COPY["en"]), locale


def test_tokens_match_the_shared_design_json():
    shared = json.loads(TOKENS_JSON.read_text())
    assert TOKENS == {"light": shared["light"], "dark": shared["dark"]}
    assert email_templates.FONT_STACK == shared["font_stack"] and email_templates.MONO_STACK == shared["mono_stack"]
    assert email_templates.SUPPORT_EMAIL == shared["support_email"]
    assert email_templates.BRAND_MARK_URL == shared["brand_mark_url"]
    assert shared["sender"] == f"{email_templates.SENDER_NAME} <noreply@billieweather.com>"


@pytest.mark.parametrize(("locale", "message"), list(rendered_all()))
def test_html_uses_only_shared_palette_colors(locale, message):
    shared = json.loads(TOKENS_JSON.read_text())
    palette = {value.upper() for mode in ("light", "dark") for value in shared[mode].values()}
    used = {value.upper() for value in HEX.findall(message.html)}
    assert used and used <= palette, used - palette
    # the light and dark page/card/text colors all appear (inline light, @media dark)
    for mode in ("light", "dark"):
        for role in ("page_bg", "card", "text", "text_muted", "header_bg"):
            assert shared[mode][role].upper() in used, (mode, role)


@pytest.mark.parametrize("locale", LOCALES)
def test_signup_link_has_a_button_a_fallback_url_and_expiry(locale):
    message = signup_link(URL, 24, locale, 2026)
    copy = COPY[locale]
    assert "token" not in message.subject and "BillieWeather" in message.subject
    assert message.html.count(f'href="{URL}"') == 2  # the button and the visible fallback link
    assert escape(copy["link_button"]) in message.html and escape(copy["link_fallback"]) in message.html
    assert f"{copy['link_button']}:\n{URL}" in message.text  # plain text: the full URL on its own line
    assert "24" in message.text and "24" in message.html
    for key in ("link_heading", "link_tagline", "link_intro", "link_ignore"):
        assert copy[key] in message.text and escape(copy[key]) in message.html, key
    footer = f"{copy['footer_tagline']}\n{copy['footer_privacy']}: https://billieweather.com/privacy\n{copy['footer_terms']}: https://billieweather.com/terms\n"
    assert footer in message.text and message.text.endswith("\u00a9 2026 BillieWeather\n")
    assert 'href="https://billieweather.com/privacy"' in message.html and 'href="https://billieweather.com/terms"' in message.html
    assert "&copy; 2026 BillieWeather" in message.html
    assert "<script" not in message.html.lower() and "javascript:" not in message.html.lower()


def test_english_copy_matches_the_design():
    message = signup_link(URL, 24, "en", 2026)
    assert message.subject == "Verify your email · BillieWeather"
    assert "Activate your BillieWeather account with one click." in message.html
    assert "Welcome to BillieWeather." in message.text and "Your financial future starts here." in message.text
    assert "Verify email &amp; get started" in message.html
    assert "For your security, this link expires in 24 hours and can only be used once." in message.text
    assert "If you didn't create a BillieWeather account, you can safely ignore this email." in message.text
    assert "BillieWeather · Your finances, made clearer." in message.text
    assert existing_account("en").subject == "You already have a BillieWeather account"


def test_the_button_is_bulletproof_and_accessible():
    html = signup_link(URL, 24, "en", 2026).html
    shared = json.loads(TOKENS_JSON.read_text())["light"]
    assert f'bgcolor="{shared["button_bg"]}"' in html and f'color:{shared["button_text"]}' in html
    assert "padding:14px 28px" in html  # 48 px tall touch target


@pytest.mark.parametrize(("locale", "message"), list(rendered_all()))
def test_html_document_structure(locale, message):
    html = message.html
    assert html.startswith("<!DOCTYPE html>")
    assert f'<html lang="{locale}"' in html
    assert '<meta name="color-scheme" content="light dark">' in html
    assert '<meta name="supported-color-schemes" content="light dark">' in html
    assert 'name="viewport"' in html
    assert "@media (prefers-color-scheme: dark)" in html and "[data-ogsc]" in html
    assert "@media only screen and (max-width:600px)" in html
    assert "max-width:560px" in html
    assert f"<title>{escape(message.subject)}</title>" in html
    # exactly one image, the static brand mark on its yellow tile; no other remote content or tracking
    assert re.findall(r'src="([^"]+)"', html) == [email_templates.BRAND_MARK_URL] and html.count("<img") == 1
    assert 'alt=""' in html and "?" not in email_templates.BRAND_MARK_URL and "url(" not in html
    assert "mailto:support@billieweather.com" in html and escape(COPY[locale]["footer_tagline"]) in html
    # preheader is hidden and never carries the code
    preheader = re.search(r'<div style="display:none;[^"]*">([^<]*)</div>', html).group(1)
    assert preheader and "token" not in preheader
    _Checker().feed(html)  # well-formed enough to parse with balanced tables


@pytest.mark.parametrize("locale", LOCALES)
def test_existing_account_has_nothing_to_click_or_type(locale):
    message = existing_account(locale, 2026)
    assert "verify-email" not in message.text + message.html and not any(ch.isdigit() for ch in message.subject)
    assert COPY[locale]["exists_intro"] in message.text


def test_unknown_locale_falls_back_to_english():
    message = signup_link(URL, 24, "fr")
    assert 'lang="en"' in message.html and message.subject == COPY["en"]["link_subject"]


def test_interpolated_values_are_escaped(monkeypatch):
    hostile = dict(COPY["en"], link_heading="<script>x</script>", link_intro='Tom & "Jerry"')
    monkeypatch.setitem(COPY, "en", hostile)
    html = signup_link('https://billieweather.com/users/verify-email#token="><b>1234</b>', 24, "en").html
    assert "<script>" not in html and "&lt;script&gt;" in html
    assert "Tom &amp; &quot;Jerry&quot;" in html and "<b>" not in html and "&lt;b&gt;" in html


class _Checker(HTMLParser):
    VOID = {"meta", "br", "link", "img", "hr", "input"}

    def __init__(self):
        super().__init__()
        self.stack: list[str] = []

    def handle_starttag(self, tag, attrs):
        if tag not in self.VOID:
            self.stack.append(tag)

    def handle_endtag(self, tag):
        assert self.stack and self.stack[-1] == tag, (tag, self.stack[-3:])
        self.stack.pop()

    def close(self):
        super().close()
        assert self.stack == []

    def feed(self, data):
        super().feed(data)
        self.close()


@pytest.mark.parametrize("locale", LOCALES)
def test_signup_email_carries_the_code_where_it_started_and_the_warning(locale):
    copy = COPY[locale]
    message = signup_link(URL, 24, locale, 2026, code="04827719", device="billie_app/ios", started_at=STARTED)
    for body in (message.text, message.html):
        assert "0482 7719" in body
        assert "2026-11-17 05:03" in body  # always UTC, said so in the sentence
        assert "BillieWeather app · iPhone / iPad" in body
    assert copy["link_code_intro"] in message.text and copy["link_code_warning"] in message.text
    assert escape(copy["link_code_warning"]) in message.html
    assert "0482" not in message.subject
    assert "{device}" in copy["link_started"] and "{time}" in copy["link_started"] and "{time}" in copy["link_started_unknown"]
    assert "UTC" in copy["link_started"] and "UTC" in copy["link_started_unknown"]
    # An unknown device is not described at all rather than guessed.
    unknown = signup_link(URL, 24, locale, 2026, code="04827719", device=None, started_at=STARTED)
    assert copy["link_started_unknown"].format(time="2026-11-17 05:03") in unknown.text


def test_the_device_in_the_email_is_never_free_text():
    message = signup_link(URL, 24, "en", 2026, code="04827719", device='<b>Call 555</b>/windows"', started_at=STARTED)
    assert "555" not in message.text + message.html and "<b>Call" not in message.html
    assert "This sign-up was started on 2026-11-17 05:03 (UTC)." in message.text
