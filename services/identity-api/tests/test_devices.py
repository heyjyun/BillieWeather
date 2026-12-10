"""The device label shown to the mailbox owner: a fixed vocabulary, never the registering client's own text."""
import pytest

from identity_api import devices

CASES = [
    ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", None, "chrome/windows"),
    ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0", None, "edge/windows"),
    ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15", None, "safari/macos"),
    ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0", None, "firefox/macos"),
    ("Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1", None, "safari/ios"),
    ("Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1", None, "chrome/ios"),
    ("Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36", None, "chrome/android"),
    ("Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36", None, "samsung/android"),
    ("Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0", None, "firefox/linux"),
    ("Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", None, "chrome/chromeos"),
    # The apps' embedded web views name no browser; the client says "app".
    ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)", "app", "billie_app/macos"),
    ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)", None, "browser/macos"),
    ("curl/8.7.1", None, "browser/unknown"),
    ("", None, "browser/unknown"),
    (None, None, "browser/unknown"),
    (12345, "app", "billie_app/unknown"),
]


@pytest.mark.parametrize(("agent", "client", "expected"), CASES)
def test_label(agent, client, expected):
    assert devices.label(agent, client) == expected


def test_every_label_comes_from_the_vocabulary_whatever_the_header_says():
    hostile = ['<script>alert(1)</script>', "Call 555-0100 / Chrome/1 on Windows\r\nX: y", "a" * 100_000, "chrome/windows/../../etc", "\x00"]
    for agent in hostile:
        for client in (None, "app", "web", "Support desk", 7, agent):
            app, _, system = devices.label(agent, client).partition("/")
            assert app in devices.APPS and system in devices.SYSTEMS
    assert len(max((devices.label(a, "app") for a in hostile), key=len)) <= 40  # fits client_label


def test_parse_and_names_never_trust_the_stored_value():
    assert devices.parse("chrome/windows") == {"app": "chrome", "os": "windows"}
    assert devices.parse(None) == devices.parse("") == devices.parse("<b>/x") == {"app": "browser", "os": "unknown"}
    assert devices.names("billie_app/ios") == ("BillieWeather app", "iPhone / iPad")
    assert devices.names("browser/unknown") == (None, None) and devices.names(None) == (None, None)
