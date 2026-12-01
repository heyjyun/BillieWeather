#!/usr/bin/env python3
"""Send one realistic account-verification email through Production Postmark and confirm delivery.

  python3 -I ops/cloud-run/postmark_test_send.py [--to admin@billieweather.com] [--wait 120]

Sends from the Production sender (billie-prod-mail-from) to a billieweather.com mailbox only, using the
Production server token (billie-prod-postmark-token). Both are read from Secret Manager into process memory
only, sent only in request headers/body, and never printed or written. The message carries a synthetic,
non-functional code and link (no account is created or changed). It is tagged `release-test`.

Afterwards it polls Postmark's outbound message details until a Delivered or Bounced event, and prints
only the MessageID, recipient, status and event types. DKIM/SPF/DMARC results are checked on the receiving
side (Cloudflare Email Routing activity for billieweather.com, or "Show original" in the destination mailbox).
Exit codes: 0 delivered, 1 failed or bounced, 2 pending (owner action), 3 timed out without a final event.
"""
import argparse
import json
import re
import secrets
import sys
import time
from email.utils import parseaddr
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import quote
from urllib.request import Request, urlopen

sys.path.insert(0, str(Path(__file__).resolve().parent))
from activate_prod import latest_enabled, secret_value  # noqa: E402

POSTMARK = "https://api.postmarkapp.com"
DOMAIN = "billieweather.com"


def http_json(url, method, payload, headers):
    """(status, parsed JSON body or {}). Error bodies are parsed but never printed whole."""
    data = json.dumps(payload).encode() if payload is not None else None
    try:
        with urlopen(Request(url, data=data, method=method, headers=headers), timeout=30) as response:
            status, raw = response.status, response.read(65536)
    except HTTPError as error:
        status, raw = error.code, error.read(65536)
    try:
        body = json.loads(raw or b"{}")
    except ValueError:
        body = {}
    return status, body if isinstance(body, dict) else {}


def sender_domain(sender):
    return parseaddr(sender)[1].rpartition("@")[2].lower()


def build_message(sender, to, code, link_token):
    subject = "Confirm your BillieWeather account"
    link = f"https://{DOMAIN}/release-test/confirm?token={link_token}"
    text = (f"Welcome to BillieWeather.\n\nYour verification code is {code}. It expires in 15 minutes.\n\n"
            f"Or confirm your email address here:\n{link}\n\n"
            "If you didn't create a BillieWeather account, you can ignore this email.\n\n"
            "(Release test message: this code and link are synthetic and do not work.)\n")
    html = (f"<p>Welcome to BillieWeather.</p><p>Your verification code is <strong>{code}</strong>. "
            f"It expires in 15 minutes.</p><p><a href=\"{link}\">Confirm your email address</a></p>"
            "<p>If you didn't create a BillieWeather account, you can ignore this email.</p>"
            "<p style=\"color:#888\">Release test message: this code and link are synthetic and do not work.</p>")
    return {"From": sender, "To": to, "Subject": subject, "TextBody": text, "HtmlBody": html,
            "MessageStream": "outbound", "Tag": "release-test", "TrackOpens": False, "TrackLinks": "None"}


def final_status(details):
    events = [e.get("Type") for e in details.get("MessageEvents", [])]
    if "Bounced" in events:
        return "bounced", events
    if "Delivered" in events:
        return "delivered", events
    return None, events


def main(argv=None, fetch=None, sleep=time.sleep):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--to", default=f"admin@{DOMAIN}")
    parser.add_argument("--wait", type=int, default=120, help="seconds to wait for a final delivery event")
    args = parser.parse_args(argv)
    fetch = fetch or http_json
    if not args.to.lower().endswith("@" + DOMAIN) or not re.fullmatch(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+", args.to):
        print(f"FAIL     recipient must be a single {DOMAIN} address")
        return 1
    token_v, sender_v = latest_enabled("billie-prod-postmark-token"), latest_enabled("billie-prod-mail-from")
    if token_v is None or sender_v is None:
        print("PENDING  add versions to billie-prod-postmark-token and billie-prod-mail-from (Secret Manager)")
        return 2
    token = secret_value("billie-prod-postmark-token", token_v)
    sender = secret_value("billie-prod-mail-from", sender_v)
    if sender_domain(sender) != DOMAIN:
        print(f"FAIL     MAIL_FROM v{sender_v} is not a {DOMAIN} address")
        return 1
    headers = {"Accept": "application/json", "Content-Type": "application/json", "X-Postmark-Server-Token": token}
    message = build_message(sender, args.to, f"{secrets.randbelow(10**6):06d}", secrets.token_urlsafe(24))
    status, body = fetch(f"{POSTMARK}/email", "POST", message, headers)
    if status != 200 or body.get("ErrorCode") != 0 or not body.get("MessageID"):
        print(f"FAIL     Postmark send HTTP {status} ErrorCode {body.get('ErrorCode')}")
        return 1
    message_id = body["MessageID"]
    print(f"PASS     accepted by Postmark (token v{token_v}, sender v{sender_v}) MessageID {message_id} to {args.to}")
    deadline = time.monotonic() + args.wait
    events = []
    while True:
        status, details = fetch(f"{POSTMARK}/messages/outbound/{quote(message_id)}/details", "GET", None, headers)
        if status == 200:
            result, events = final_status(details)
            if result == "delivered":
                print(f"PASS     delivered; status {details.get('Status')}; events {', '.join(events)}")
                return 0
            if result == "bounced":
                print(f"FAIL     bounced; events {', '.join(events)}")
                return 1
        if time.monotonic() >= deadline:
            print(f"TIMEOUT  no final event after {args.wait}s (last HTTP {status}; events {', '.join(events) or 'none'})")
            return 3
        sleep(5)


if __name__ == "__main__":
    sys.exit(main())
