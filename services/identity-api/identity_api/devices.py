"""A coarse, fixed-vocabulary description of the device that started a registration.

The verification email and the link page show it ("Chrome on Windows, 14:03") so the owner of the mailbox can
tell their own sign-up from one somebody else started for their address. It is derived from the User-Agent
header, but the header itself is never stored or shown: every value here comes from the two small vocabularies
below, so a registering client cannot put text of its choosing in front of the mailbox owner.

Stored as "<app>/<os>" in identity.pending_registrations.client_label.
"""
from __future__ import annotations

APPS = ("billie_app", "edge", "opera", "samsung", "firefox", "chrome", "safari", "browser")
SYSTEMS = ("ios", "android", "macos", "windows", "chromeos", "linux", "unknown")

_APP_NAMES = {"billie_app": "BillieWeather app", "edge": "Edge", "opera": "Opera", "samsung": "Samsung Internet", "firefox": "Firefox",
              "chrome": "Chrome", "safari": "Safari"}
_SYSTEM_NAMES = {"ios": "iPhone / iPad", "android": "Android", "macos": "Mac", "windows": "Windows", "chromeos": "ChromeOS", "linux": "Linux"}


def _system(agent: str) -> str:
    if "iphone" in agent or "ipad" in agent or "ipod" in agent:
        return "ios"
    if "android" in agent:
        return "android"
    if "cros" in agent:
        return "chromeos"
    if "windows" in agent:
        return "windows"
    if "mac os x" in agent or "macintosh" in agent:
        return "macos"
    if "linux" in agent or "x11" in agent:
        return "linux"
    return "unknown"


def _app(agent: str) -> str:
    if "edg/" in agent or "edga/" in agent or "edgios/" in agent:
        return "edge"
    if "opr/" in agent or "opera" in agent:
        return "opera"
    if "samsungbrowser/" in agent:
        return "samsung"
    if "firefox/" in agent or "fxios/" in agent:
        return "firefox"
    if "chrome/" in agent or "crios/" in agent or "chromium/" in agent:
        return "chrome"
    if "safari/" in agent and "version/" in agent:
        return "safari"
    return "browser"


def label(user_agent: object, client: object = None) -> str:
    """`client` is the registering client's own hint: "app" for the BillieWeather apps (their embedded web views
    have no browser name), anything else is ignored."""
    agent = user_agent.lower()[:512] if isinstance(user_agent, str) else ""
    app = "billie_app" if client == "app" else _app(agent)
    return f"{app}/{_system(agent)}"


def parse(value: object) -> dict:
    """{"app": ..., "os": ...} for API responses; unknown or missing labels become browser/unknown."""
    app, _, system = value.partition("/") if isinstance(value, str) else ("", "", "")
    return {"app": app if app in APPS else "browser", "os": system if system in SYSTEMS else "unknown"}


def names(value: object) -> tuple[str | None, str | None]:
    """(app name, system name) as product names that are not translated; None where unknown."""
    parsed = parse(value)
    return _APP_NAMES.get(parsed["app"]), _SYSTEM_NAMES.get(parsed["os"])
