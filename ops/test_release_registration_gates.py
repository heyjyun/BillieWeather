"""Offline tests of the registration-aware release gates (owner policy 2026-12-05: invitation-only private beta).

The reviewed manifest (ops/production-features.json, `production_features.py registration`) is the source of truth.
These run the real `identity` and `acceptance` stage bodies of ops/release.sh against a stub `curl` that answers
from a per-test table, so every check is exercised without the network:

  python3 -m unittest ops/test_release_registration_gates.py
"""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import release_harness  # noqa: E402

REPO, COMMIT = release_harness.scratch_repository()
RELEASE = REPO / "ops/release.sh"
sys.path.insert(0, str(HERE))
import production_features as pf  # noqa: E402

FAKE_CURL = r'''#!/usr/bin/env python3
import json, os, sys
args = sys.argv[1:]
table = json.load(open(os.environ["FAKE_CURL_TABLE"]))
method, url, fmt, quiet_body, data = "GET", "", "", False, []
i = 0
while i < len(args):
    a = args[i]
    if a == "-X": method = args[i + 1]; i += 1
    elif a == "-w": fmt = args[i + 1]; i += 1
    elif a == "-o": quiet_body = args[i + 1] == "/dev/null"; i += 1
    elif a in ("-H", "-c", "-b", "--max-time"): i += 1
    elif a in ("--data", "--data-urlencode"): data.append(args[i + 1]); i += 1
    elif a.startswith("http"): url = a
    i += 1
if data and method == "GET": method = "POST"
path = "/" + url.split("://", 1)[1].split("/", 1)[1] if url.count("/") >= 3 else "/"
host = url.split("://", 1)[1].split("/", 1)[0]
key = f"{method} {host}{path}"
with open(os.environ["FAKE_CURL_LOG"], "a") as log:
    log.write(json.dumps({"key": key, "data": data}) + "\n")
status, body = table.get(key, [404, ""])
if not quiet_body: sys.stdout.write(body)
sys.stdout.write(fmt.replace("%{http_code}", str(status)))
'''

API = "api.billieweather.com"
ID = "id.billieweather.com"
CSRF = '<meta name="csrf-token" content="tok+en/123==" />'
CLOSED_PAGE = (f'<html><head>{CSRF}</head><body><div class="bw-panel" id="registration-closed" data-registration="closed">'
               '<p class="bw-auth-badge">Private Beta</p>'
               '<button type="button" class="bw-button bw-button-dark bw-button-locked" disabled aria-disabled="true">Sign up</button>'
               '<a class="bw-button bw-button-outline" data-request-trial '
               'href="mailto:yzhou63@chicagobooth.edu?subject=BillieWeather%20Trial%20Account%20Request">Request a Trial Account</a>'
               '<a href="/users/sign_in">Sign in</a></div></body></html>')
OPEN_PAGE = (f'<html><head>{CSRF}</head><body><div id="verified-registration" data-identity="https://id.billieweather.com">'
             '<form data-register novalidate><button data-verify-email disabled>Verify</button></form></div></body></html>')
CONFIG_CLOSED = {"registration_open": False, "email_verification": "required", "mail_delivery": "postmark"}


class RegistrationGateTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.audit = self.tmp / "audit"
        self.bin = self.tmp / "bin"
        self.bin.mkdir()
        (self.bin / "curl").write_text(FAKE_CURL)
        # gcloud is never reached by the registration checks; when acceptance gets past them it fails here, offline.
        (self.bin / "gcloud").write_text("#!/bin/sh\necho 'offline test: no gcloud' >&2\nexit 1\n")
        for tool in ("curl", "gcloud"):
            (self.bin / tool).chmod(0o755)
        self.commit = COMMIT
        (self.audit / self.commit).mkdir(parents=True)
        self.table_file = self.tmp / "table.json"
        self.log_file = self.tmp / "curl.log"
        self.table = {
            f"GET {ID}/health": [200, "{}"],
            f"OPTIONS {ID}/v1/registrations": [204, ""],
            f"GET {ID}/v1/config": [200, json.dumps(CONFIG_CLOSED)],
            f"POST {ID}/v1/registrations": [403, '{"error":"registration_closed"}'],
            f"GET {API}/up": [200, ""],
            f"GET {API}/api/client/v1/account": [401, ""],
            f"GET {API}/users/sign_up": [200, CLOSED_PAGE],
            f"POST {API}/users": [403, CLOSED_PAGE],
            f"OPTIONS {API}/api/client/v1/session": [204, ""],
            f"GET {API}/api/client/v1/module_preferences": [401, ""],
        }
        self.gates(("preflight", "passed", "p"), ("regression", "passed", "regression"))
        (self.audit / self.commit / "regression.json").write_text(json.dumps({"commit": self.commit, "passed": True}))
        self.gates(("backup", "passed", "/b/production-20261205T000000Z.dump.gpg"),
                   ("rehearse", "passed", "r"), ("migrate", "passed", "m"),
                   ("deploy", "passed", "Cloud Run Production 9c0c8ab352a3: rails billie-prod-rails-00020-abc …"))

    def gates(self, *events):
        with open(self.audit / self.commit / "gates.jsonl", "a") as out:
            for stage, result, evidence in events:
                out.write(json.dumps({"stage": stage, "result": result, "at": "2026-12-05T00:00:00Z",
                                      "operator": "test", "evidence": evidence}, separators=(",", ":")) + "\n")

    def run_stage(self, stage):
        self.table_file.write_text(json.dumps(self.table))
        environment = {k: v for k, v in os.environ.items() if not k.startswith(("BILLIE_CLOUD_RUN_", "BILLIE_RELEASE_"))}
        environment.update(PATH=f"{self.bin}:{os.environ['PATH']}", BILLIE_RELEASE_AUDIT=str(self.audit),
                           FAKE_CURL_TABLE=str(self.table_file), FAKE_CURL_LOG=str(self.log_file))
        result = subprocess.run([str(RELEASE), stage, self.commit], capture_output=True, text=True, env=environment, timeout=120)
        last = [json.loads(line) for line in (self.audit / self.commit / "gates.jsonl").read_text().splitlines()][-1]
        return result, last

    def calls(self):
        return [json.loads(line) for line in self.log_file.read_text().splitlines()] if self.log_file.exists() else []

    # identity ----------------------------------------------------------------------------------------------------

    def test_manifest_approves_closed(self):
        self.assertEqual(pf.registration_state(pf.load()), "closed")

    def test_identity_passes_when_closed_config_and_refusal_match(self):
        result, last = self.run_stage("identity")
        self.assertEqual(last["stage"], "identity")
        self.assertEqual(last["result"], "passed", result.stdout + result.stderr)
        self.assertIn("registration closed (approved), public registration refused 403", last["evidence"])

    def test_identity_fails_when_identity_still_reports_open(self):
        self.table[f"GET {ID}/v1/config"] = [200, json.dumps(dict(CONFIG_CLOSED, registration_open=True))]
        _, last = self.run_stage("identity")
        self.assertEqual((last["stage"], last["result"]), ("identity", "failed"))
        self.assertIn("registration_open", last["evidence"])
        # The account-creation probe is never sent unless /v1/config already reports registration closed.
        self.assertNotIn(f"POST {ID}/v1/registrations", [c["key"] for c in self.calls()])

    def test_identity_fails_on_missing_or_non_boolean_registration_state(self):
        for config in ({"email_verification": "required", "mail_delivery": "postmark"}, dict(CONFIG_CLOSED, registration_open=0),
                       dict(CONFIG_CLOSED, registration_open="false")):
            self.table[f"GET {ID}/v1/config"] = [200, json.dumps(config)]
            _, last = self.run_stage("identity")
            self.assertEqual(last["result"], "failed", config)

    def test_identity_fails_on_unreadable_config(self):
        self.table[f"GET {ID}/v1/config"] = [502, "<html>bad gateway</html>"]
        _, last = self.run_stage("identity")
        self.assertEqual(last["result"], "failed")

    def test_identity_fails_when_a_public_registration_is_not_refused(self):
        for answer in ([202, '{"registration_id":"x"}'], [403, '{"error":"policy_acceptance_required"}'], [503, "{}"]):
            self.table[f"POST {ID}/v1/registrations"] = answer
            _, last = self.run_stage("identity")
            self.assertEqual(last["result"], "failed", answer)

    def test_identity_keeps_verification_and_postmark_required(self):
        self.table[f"GET {ID}/v1/config"] = [200, json.dumps(dict(CONFIG_CLOSED, mail_delivery="unavailable"))]
        _, last = self.run_stage("identity")
        self.assertEqual(last["result"], "failed")

    # acceptance --------------------------------------------------------------------------------------------------

    def accepted_until_features(self):
        self.gates(("identity", "passed", "Identity ok"))
        result, last = self.run_stage("acceptance")
        self.assertEqual(last["stage"], "acceptance")
        return result, last

    def test_acceptance_verifies_the_closed_page_and_the_server_side_refusal(self):
        _, last = self.accepted_until_features()
        # Every registration check passed; the stage then stops at the feature/env check (offline gcloud), which is
        # where the live BILLIE_PUBLIC_REGISTRATION=closed / REGISTRATION_ENABLED=false requirement is enforced.
        self.assertIn("closed web sign-up 200", last["evidence"])
        self.assertIn("direct POST /users 403", last["evidence"])
        self.assertEqual(last["result"], "failed")
        post = next(c for c in self.calls() if c["key"] == f"POST {API}/users")
        self.assertIn("authenticity_token=tok+en/123==", post["data"])

    def test_acceptance_fails_on_the_old_open_page_while_closed_is_approved(self):
        self.table[f"GET {API}/users/sign_up"] = [200, OPEN_PAGE]
        _, last = self.accepted_until_features()
        self.assertIn("expected the closed Private Beta Sign Up page", last["evidence"])

    def test_acceptance_fails_when_any_closed_page_element_is_missing(self):
        for missing in ('class="bw-auth-badge"', ' disabled aria-disabled="true"', 'href="/users/sign_in"',
                        "mailto:yzhou63@chicagobooth.edu", 'id="registration-closed"'):
            self.table[f"GET {API}/users/sign_up"] = [200, CLOSED_PAGE.replace(missing, "")]
            self.log_file.unlink(missing_ok=True)
            _, last = self.accepted_until_features()
            self.assertIn("expected the closed Private Beta Sign Up page", last["evidence"], missing)

    def test_acceptance_fails_when_the_closed_page_still_carries_a_registration_form(self):
        self.table[f"GET {API}/users/sign_up"] = [200, CLOSED_PAGE.replace("</body>", "<form data-register></form></body>")]
        _, last = self.accepted_until_features()
        self.assertIn("expected the closed Private Beta Sign Up page", last["evidence"])

    def test_acceptance_fails_when_the_refusal_is_only_csrf_or_a_redirect(self):
        for answer in ([422, "InvalidAuthenticityToken"], [303, ""], [200, CLOSED_PAGE], [403, "forbidden"]):
            self.table[f"POST {API}/users"] = answer
            _, last = self.accepted_until_features()
            self.assertIn("expected 403 from the closed registration gate", last["evidence"], answer)

    def test_acceptance_fails_without_a_csrf_token(self):
        page = CLOSED_PAGE.replace(CSRF, "")
        self.table[f"GET {API}/users/sign_up"] = [200, page]
        _, last = self.accepted_until_features()
        self.assertIn("server-side refusal unverifiable", last["evidence"])


if __name__ == "__main__":
    unittest.main()
