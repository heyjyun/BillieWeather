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
from email.utils import formataddr, parseaddr
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import quote
from urllib.request import Request, urlopen

sys.path.insert(0, str(Path(__file__).resolve().parent))
from activate_prod import latest_enabled, secret_value  # noqa: E402

POSTMARK = "https://api.postmarkapp.com"
DOMAIN = "billieweather.com"
BRAND = "BillieWeather"
STREAM = "outbound"  # Postmark's default Transactional stream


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


def display_sender(sender):
    """`BillieWeather <address>` when the secret holds a bare address; an existing display name is kept."""
    name, address = parseaddr(sender)
    return formataddr((name or BRAND, address))


SUBJECT = "Verify your BillieWeather account"


def build_message(sender, to, code, link_token):
    link = f"https://{DOMAIN}/release-test/verify?token={link_token}"
    spaced = f"{code[:3]} {code[3:]}"
    text = (f"Verify your BillieWeather account\n\n"
            f"Thanks for signing up for BillieWeather. Enter this code in the app to verify your email address:\n\n"
            f"    {spaced}\n\n"
            f"The code expires in 15 minutes. You can also verify here:\n{link}\n\n"
            "If you didn't create a BillieWeather account, you can ignore this email. Nobody can use this "
            "address without the code.\n\n"
            "-- \nBillieWeather · billieweather.com\n"
            "Questions? Write to support@billieweather.com.\n\n"
            "[Release test] This code and link are synthetic and do not verify any account.\n")
    html = f"""<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{SUBJECT}</title></head>
<body style="margin:0;padding:0;background:#f3f6fa;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;color:#1d2733;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f6fa;padding:32px 12px;">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:12px;overflow:hidden;">
<tr><td style="background:#2f6fb5;padding:20px 28px;color:#ffffff;font-size:20px;font-weight:600;letter-spacing:.2px;">BillieWeather</td></tr>
<tr><td style="padding:28px;">
<h1 style="margin:0 0 12px;font-size:22px;font-weight:600;">Verify your email address</h1>
<p style="margin:0 0 20px;font-size:15px;line-height:22px;">Thanks for signing up for BillieWeather. Enter this code in the app to finish creating your account:</p>
<p style="margin:0 0 20px;text-align:center;"><span style="display:inline-block;padding:12px 22px;background:#eef3f9;border-radius:8px;font-size:28px;font-weight:700;letter-spacing:6px;font-family:'SF Mono',Menlo,Consolas,monospace;">{spaced}</span></p>
<p style="margin:0 0 24px;font-size:14px;line-height:21px;color:#4a5866;">The code expires in 15 minutes.</p>
<p style="margin:0 0 24px;text-align:center;"><a href="{link}" style="display:inline-block;padding:12px 24px;background:#2f6fb5;color:#ffffff;text-decoration:none;border-radius:8px;font-size:15px;font-weight:600;">Verify email address</a></p>
<p style="margin:0;font-size:13px;line-height:20px;color:#4a5866;">If you didn't create a BillieWeather account, you can ignore this email. Nobody can use this address without the code.</p>
</td></tr>
<tr><td style="padding:16px 28px;border-top:1px solid #e3e9f0;font-size:12px;line-height:18px;color:#7a8794;">BillieWeather · <a href="https://{DOMAIN}" style="color:#7a8794;">billieweather.com</a> · Questions? <a href="mailto:support@{DOMAIN}" style="color:#7a8794;">support@{DOMAIN}</a><br>
<span style="color:#a0522d;">Release test: this code and link are synthetic and do not verify any account.</span></td></tr>
</table></td></tr></table></body></html>"""
    return {"From": display_sender(sender), "To": to, "Subject": SUBJECT, "TextBody": text, "HtmlBody": html,
            "MessageStream": STREAM, "Tag": "release-test", "TrackOpens": False, "TrackLinks": "None"}


def final_status(details):
    events = [e.get("Type") for e in details.get("MessageEvents", [])]
    if "Bounced" in events:
        return "bounced", events
    if "Delivered" in events:
        return "delivered", events
    return None, events


def delivery_note(details):
    """The receiving MTA's response from the Delivered event, single line and truncated."""
    for event in details.get("MessageEvents", []):
        if event.get("Type") == "Delivered":
            note = str((event.get("Details") or {}).get("DeliveryMessage") or "")
            return " ".join(note.split())[:200] or "none"
    return "none"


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
    status, stream = fetch(f"{POSTMARK}/message-streams/{STREAM}", "GET", None, headers)
    if status != 200 or stream.get("MessageStreamType") != "Transactional":
        print(f"FAIL     stream '{STREAM}' check HTTP {status} type {stream.get('MessageStreamType')}")
        return 1
    print(f"PASS     stream '{STREAM}' is Transactional ({stream.get('Name')})")
    message = build_message(sender, args.to, f"{secrets.randbelow(10**6):06d}", secrets.token_urlsafe(24))
    status, body = fetch(f"{POSTMARK}/email", "POST", message, headers)
    if status != 200 or body.get("ErrorCode") != 0 or not body.get("MessageID"):
        print(f"FAIL     Postmark send HTTP {status} ErrorCode {body.get('ErrorCode')}")
        return 1
    message_id = body["MessageID"]
    print(f"PASS     accepted by Postmark (token v{token_v}, sender v{sender_v}) MessageID {message_id} "
          f"From {message['From']} To {args.to} SubmittedAt {body.get('SubmittedAt')}")
    deadline = time.monotonic() + args.wait
    events = []
    while True:
        status, details = fetch(f"{POSTMARK}/messages/outbound/{quote(message_id)}/details", "GET", None, headers)
        if status == 200:
            result, events = final_status(details)
            if result == "delivered":
                print(f"PASS     delivered; status {details.get('Status')}; events {', '.join(events)}")
                print(f"INFO     receiving server: {delivery_note(details)}")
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
