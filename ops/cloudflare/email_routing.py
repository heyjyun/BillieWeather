#!/usr/bin/env python3
"""Inspect, apply or roll back Cloudflare Email Routing for billieweather.com (inbound forwarding only).

  python3 -I ops/cloudflare/email_routing.py --destination OWNER@EXAMPLE              # read-only report
  python3 -I ops/cloudflare/email_routing.py --destination OWNER@EXAMPLE --apply      # idempotent changes
  python3 -I ops/cloudflare/email_routing.py --destination ... --apply --replace-porkbun-mail
  python3 -I ops/cloudflare/email_routing.py --rollback ~/BillieWeather-Releases/cloudflare/email-state-....json

Token: CLOUDFLARE_API_TOKEN from the environment, or a hidden prompt. It is never printed or stored.
The destination address is passed on the command line so it never lands in this public repository.

--apply, in order:
  1. adds the destination address if missing. Cloudflare emails it a verification link
  2. enables Email Routing, which adds and locks Cloudflare's MX, SPF and DKIM records. If the apex still has
     Porkbun forwarding MX/SPF records, this step stops unless --replace-porkbun-mail is given. The removed
     records are saved to a 0600 state file for --rollback. Any other conflicting mail record always stops it
  3. creates the four literal forwarding rules that are missing. Rules need a verified destination, so rerun
     after clicking the verification link. A rule for the same address with a different action is reported,
     never overwritten
  4. leaves catch-all disabled (disables it only if it is enabled)
Outbound mail (Postmark) is not touched: it signs with its own DKIM selector and Return-Path domain.
"""
from __future__ import annotations

import argparse
import datetime as dt
import getpass
import json
import os
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from activate import STATE_DIR, Cloudflare, die, say  # noqa: E402

DOMAIN = "billieweather.com"
LOCAL_PARTS = ("admin", "support", "hello", "noreply")
CLOUDFLARE_MX = ".mx.cloudflare.net"
PORKBUN = re.compile(r"(^|\.)(fwd\d+\.porkbun\.com)\.?$|include:_spf\.porkbun\.com")


def client() -> Cloudflare:
    token = os.environ.get("CLOUDFLARE_API_TOKEN") or getpass.getpass("Cloudflare API token (hidden): ").strip()
    if not token:
        die("a scoped Cloudflare API token is required")
    cf = Cloudflare.__new__(Cloudflare)
    cf.token, cf.zone, cf.account = token, "", ""
    zones = cf.call("GET", f"/zones?name={DOMAIN}") or []
    if len(zones) != 1:
        die(f"the token cannot see exactly one zone named {DOMAIN}")
    cf.zone, cf.account = zones[0]["id"], zones[0]["account"]["id"]
    return cf


def records(cf, name: str, kind: str) -> list[dict]:
    return cf.call("GET", f"/zones/{cf.zone}/dns_records?type={kind}&name={name}&per_page=100") or []


def spf(record: dict) -> bool:
    return record.get("content", "").strip('"').startswith("v=spf1")


def inspect(cf) -> dict:
    state = {
        "settings": cf.call("GET", f"/zones/{cf.zone}/email/routing") or {},
        "mx": records(cf, DOMAIN, "MX"),
        "spf": [r for r in records(cf, DOMAIN, "TXT") if spf(r)],
        "dkim": cf.call("GET", f"/zones/{cf.zone}/dns_records?type=TXT&name.endswith=._domainkey.{DOMAIN}&per_page=100") or [],
        "dmarc": records(cf, f"_dmarc.{DOMAIN}", "TXT"),
        "addresses": cf.call("GET", f"/accounts/{cf.account}/email/routing/addresses?per_page=50") or [],
        "rules": cf.call("GET", f"/zones/{cf.zone}/email/routing/rules?per_page=50") or [],
        "catch_all": cf.call("GET", f"/zones/{cf.zone}/email/routing/rules/catch_all") or {},
    }
    foreign_mx = [r for r in state["mx"] if not r["content"].rstrip(".").endswith(CLOUDFLARE_MX)]
    foreign_spf = [r for r in state["spf"] if "_spf.mx.cloudflare.net" not in r["content"]]
    state["porkbun"] = [r for r in foreign_mx + foreign_spf if PORKBUN.search(r["content"].strip('"'))]
    state["other_conflicts"] = [r for r in foreign_mx + foreign_spf if r not in state["porkbun"]]
    return state


def rule_for(rules: list[dict], address: str) -> dict | None:
    for rule in rules:
        if any(m.get("type") == "literal" and m.get("field") == "to" and m.get("value", "").lower() == address for m in rule.get("matchers", [])):
            return rule
    return None


def forwards_to(rule: dict, destination: str) -> bool:
    return rule.get("enabled") is True and [a.get("type") for a in rule.get("actions", [])] == ["forward"] and \
        [v.lower() for v in rule["actions"][0].get("value", [])] == [destination]


def report(state: dict, destination: str) -> list[tuple[str, str, str]]:
    rows = []
    settings = state["settings"]
    ready = settings.get("enabled") is True and settings.get("status") == "ready"
    rows.append(("PASS" if ready else "PENDING", "Email Routing", f"enabled={settings.get('enabled')} status={settings.get('status')}"))
    address = next((a for a in state["addresses"] if a.get("email", "").lower() == destination), None)
    rows.append(("PASS" if address and address.get("verified") else "PENDING", "destination address",
                 "verified" if address and address.get("verified") else ("added; open Cloudflare's verification email and select Verify email address" if address else "not added")))
    for part in LOCAL_PARTS:
        target = f"{part}@{DOMAIN}"
        rule = rule_for(state["rules"], target)
        if rule is None:
            rows.append(("PENDING", f"rule {target}", "missing"))
        else:
            rows.append(("PASS" if forwards_to(rule, destination) else "CONFLICT", f"rule {target}",
                         "forwards to the destination" if forwards_to(rule, destination) else "exists with a different action; not changed"))
    catch_all = state["catch_all"]
    rows.append(("PASS" if catch_all.get("enabled") is not True else "PENDING", "catch-all", f"enabled={catch_all.get('enabled')}"))
    mx = sorted(r["content"].rstrip(".") for r in state["mx"])
    rows.append(("PASS" if mx and all(m.endswith(CLOUDFLARE_MX) for m in mx) else "PENDING", "MX", ", ".join(mx) or "none"))
    spfs = [r["content"].strip('"') for r in state["spf"]]
    rows.append(("PASS" if len(spfs) == 1 and "_spf.mx.cloudflare.net" in spfs[0] else ("CONFLICT" if len(spfs) > 1 else "PENDING"), "SPF", " | ".join(spfs) or "none"))
    selectors = sorted(r["name"].split("._domainkey")[0] for r in state["dkim"])
    rows.append(("PASS" if any(s.startswith("cf20") for s in selectors) else "PENDING", "DKIM (Cloudflare forwarding)", ", ".join(selectors) or "none"))
    rows.append(("INFO", "DMARC", state["dmarc"][0]["content"].strip('"') if state["dmarc"] else "none (optional; see docs/infrastructure/EMAIL.md)"))
    for record in state["porkbun"]:
        rows.append(("CONFLICT", f"Porkbun {record['type']}", f"{record['content']} (replaced only with --replace-porkbun-mail)"))
    for record in state["other_conflicts"]:
        rows.append(("CONFLICT", f"other {record['type']}", f"{record['content']} (never changed automatically)"))
    return rows


def apply(cf, state: dict, destination: str, replace_porkbun: bool) -> None:
    if not any(a.get("email", "").lower() == destination for a in state["addresses"]):
        cf.call("POST", f"/accounts/{cf.account}/email/routing/addresses", {"email": destination})
        say("added the destination address; Cloudflare sent it a verification email")
    settings = state["settings"]
    if not (settings.get("enabled") is True and settings.get("status") == "ready"):
        if state["other_conflicts"]:
            say("not enabling Email Routing: a non-Porkbun mail record conflicts (see the report)")
        elif state["porkbun"] and not replace_porkbun:
            say("not enabling Email Routing: Porkbun forwarding MX/SPF records are live. Rerun with --replace-porkbun-mail")
        else:
            if state["porkbun"]:
                STATE_DIR.mkdir(parents=True, exist_ok=True)
                path = STATE_DIR / f"email-state-{dt.datetime.now(dt.UTC).strftime('%Y%m%dT%H%M%SZ')}.json"
                path.touch(mode=0o600, exist_ok=False)
                path.write_text(json.dumps({"zone": cf.zone, "removed": state["porkbun"]}, indent=2))
                for record in state["porkbun"]:
                    cf.call("DELETE", f"/zones/{cf.zone}/dns_records/{record['id']}")
                say(f"removed {len(state['porkbun'])} Porkbun mail records; rollback: --rollback {path}")
            cf.call("POST", f"/zones/{cf.zone}/email/routing/dns", {"name": DOMAIN})
            say("enabled Email Routing (Cloudflare adds and locks its MX, SPF and DKIM records)")
    verified = any(a.get("email", "").lower() == destination and a.get("verified") for a in state["addresses"])
    for part in LOCAL_PARTS:
        target = f"{part}@{DOMAIN}"
        if rule_for(state["rules"], target):
            continue
        if not verified:
            say(f"rule {target}: waiting for the destination to be verified; rerun --apply afterwards")
            continue
        cf.call("POST", f"/zones/{cf.zone}/email/routing/rules", {
            "name": f"{part} -> owner", "enabled": True,
            "matchers": [{"type": "literal", "field": "to", "value": target}],
            "actions": [{"type": "forward", "value": [destination]}]})
        say(f"rule {target}: created")
    catch_all = state["catch_all"]
    if catch_all.get("enabled") is True:
        cf.call("PUT", f"/zones/{cf.zone}/email/routing/rules/catch_all", {
            "enabled": False, "matchers": [{"type": "all"}], "actions": catch_all.get("actions") or [{"type": "drop"}]})
        say("catch-all: disabled")


def rollback(cf, path: str) -> None:
    saved = json.loads(Path(path).read_text())
    if saved["zone"] != cf.zone:
        die("the state file belongs to another zone")
    cf.call("DELETE", f"/zones/{cf.zone}/email/routing/dns")
    leftover = [r for r in records(cf, DOMAIN, "MX") if r["content"].rstrip(".").endswith(CLOUDFLARE_MX)] + \
        [r for r in records(cf, DOMAIN, "TXT") if spf(r) and "_spf.mx.cloudflare.net" in r["content"]]
    for record in leftover:  # only Cloudflare's own routing records, if disabling left any behind
        cf.call("DELETE", f"/zones/{cf.zone}/dns_records/{record['id']}")
    for record in saved["removed"]:
        cf.call("POST", f"/zones/{cf.zone}/dns_records", {k: record[k] for k in ("type", "name", "content", "ttl", "priority", "proxied", "comment") if k in record and record[k] is not None})
    say(f"disabled Email Routing and restored {len(saved['removed'])} Porkbun mail records")


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--destination", help="the owner's forwarding mailbox (not stored)")
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--replace-porkbun-mail", action="store_true", help="owner approval to replace Porkbun forwarding MX/SPF")
    parser.add_argument("--rollback")
    args = parser.parse_args(argv)
    cf = client()
    if args.rollback:
        rollback(cf, args.rollback)
        return 0
    if not args.destination or not re.fullmatch(r"[^@\s]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}", args.destination):
        parser.error("--destination must be one email address")
    destination = args.destination.lower()
    if args.apply:
        apply(cf, inspect(cf), destination, args.replace_porkbun_mail)
    rows = report(inspect(cf), destination)
    for status, name, detail in rows:
        say(f"{status:<8} {name} — {detail}")
    return 1 if any(s == "CONFLICT" for s, _, _ in rows) else 0


if __name__ == "__main__":
    sys.exit(main())
