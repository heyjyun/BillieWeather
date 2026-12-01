"""Identity API email design: shared tokens, both bodies, all six languages, no code in subjects, escaping."""
import json
import re
from html import escape
from html.parser import HTMLParser
from pathlib import Path

import pytest

from identity_api import email_templates
from identity_api.email_templates import COPY, TOKENS, existing_account, signup_code
from identity_api.validation import LOCALES

TOKENS_JSON = Path(__file__).resolve().parents[3] / "docs" / "design" / "transactional-email-tokens.json"
HEX = re.compile(r"#[0-9A-Fa-f]{6}\b")


def rendered_all():
    for locale in LOCALES:
        yield locale, signup_code("12345678", 15, locale)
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
def test_signup_code_subject_has_no_code_and_bodies_do(locale):
    message = signup_code("12345678", 15, locale)
    assert not any(ch.isdigit() for ch in message.subject)
    assert "BillieWeather" in message.subject
    assert "    1234-5678\n" in message.text and "1234-5678" in message.html
    assert "15" in message.text
    assert message.text.endswith("-- \nBillieWeather\nsupport@billieweather.com\n")


def test_english_subjects():
    assert signup_code("12345678", 15, "en").subject == "Verify your BillieWeather email"
    assert existing_account("en").subject == "You already have a BillieWeather account"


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
    assert "<img" not in html and "src=" not in html and "url(" not in html  # no remote images or tracking
    assert "support@billieweather.com" in html and escape(COPY[locale]["footer_reason"]) in html
    # preheader is hidden and never carries the code
    preheader = re.search(r'<div style="display:none;[^"]*">([^<]*)</div>', html).group(1)
    assert preheader and "1234" not in preheader
    _Checker().feed(html)  # well-formed enough to parse with balanced tables


@pytest.mark.parametrize("locale", LOCALES)
def test_existing_account_has_no_code_or_digits_in_text(locale):
    message = existing_account(locale)
    assert not any(ch.isdigit() for ch in message.text + message.subject)
    assert COPY[locale]["exists_intro"] in message.text


def test_unknown_locale_falls_back_to_english():
    message = signup_code("12345678", 15, "fr")
    assert 'lang="en"' in message.html and message.subject == COPY["en"]["code_subject"]


def test_interpolated_values_are_escaped(monkeypatch):
    hostile = dict(COPY["en"], code_heading="<script>x</script>", code_intro='Tom & "Jerry"')
    monkeypatch.setitem(COPY, "en", hostile)
    html = signup_code("<b>1234</b>", 15, "en").html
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
