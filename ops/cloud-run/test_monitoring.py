"""Mocked tests for monitoring.py: no gcloud or Cloud Monitoring call is made."""
import contextlib
import io
import sys
import unittest
from pathlib import Path
from unittest import mock
from urllib.error import HTTPError

sys.path.insert(0, str(Path(__file__).resolve().parent))
import monitoring  # noqa: E402

API = "https://monitoring.googleapis.com/v3/projects/billieweather"


class FakeMonitoring:
    """In-memory Cloud Monitoring: list (with one extra page for alert policies) and create."""

    def __init__(self, existing=None, fail_post=None):
        self.store = {"notificationChannels": [], "uptimeCheckConfigs": [], "alertPolicies": []}
        for collection, items in (existing or {}).items():
            self.store[collection].extend(items)
        self.calls, self.fail_post, self.counter = [], fail_post, 0

    def __call__(self, url, method, payload):
        self.calls.append((url, method, payload))
        collection = url[len(API) + 1:].split("?", 1)[0]
        if method == "GET":
            items = self.store[collection]
            if collection == "alertPolicies" and "pageToken" not in url and items:
                return {collection: items[:1], "nextPageToken": "p2"}
            if collection == "alertPolicies" and "pageToken" in url:
                return {collection: items[1:]}
            return {collection: list(items)}
        if method == "POST":
            if self.fail_post:
                raise HTTPError(url, self.fail_post, "error", {}, io.BytesIO(b"{}"))
            self.counter += 1
            created = dict(payload, name=f"projects/billieweather/{collection}/id{self.counter}")
            self.store[collection].append(created)
            return created
        raise AssertionError(f"unexpected {method} {url}")

    def posts(self):
        return [(url, payload) for url, method, payload in self.calls if method == "POST"]


def run(argv, fake=None):
    out = io.StringIO()
    with mock.patch.object(monitoring, "token", side_effect=AssertionError("token must not be requested")), \
            contextlib.redirect_stdout(out):
        code = monitoring.main(list(argv), fetch=fake)
    return code, out.getvalue()


class MonitoringTest(unittest.TestCase):
    def test_dry_run_only_lists(self):
        fake = FakeMonitoring()
        code, out = run(["--email", "ops@example.com"], fake)
        self.assertEqual(0, code)
        self.assertEqual([], fake.posts())
        self.assertTrue(all(method == "GET" for _u, method, _p in fake.calls))
        self.assertIn("DRY RUN", out)
        self.assertIn("planned 7", out)  # channel, 2 checks, 2 uptime policies, 2 error policies

    def test_offline_makes_no_call_and_prints_bodies(self):
        fake = FakeMonitoring()
        code, out = run(["--email", "ops@example.com", "--offline"], fake)
        self.assertEqual(0, code)
        self.assertEqual([], fake.calls)
        self.assertIn('"email_address": "ops@example.com"', out)
        self.assertIn("planned 7", out)

    def test_apply_creates_everything_with_links(self):
        fake = FakeMonitoring()
        code, out = run(["--email", "ops@example.com", "--apply", "--include-render"], fake)
        self.assertEqual(0, code, out)
        posts = fake.posts()
        self.assertEqual(9, len(posts))
        channel_url, channel = posts[0]
        self.assertEqual(f"{API}/notificationChannels", channel_url)
        self.assertEqual({"email_address": "ops@example.com"}, channel["labels"])
        checks = [p for u, p in posts if u.endswith("/uptimeCheckConfigs")]
        self.assertEqual({("api.billieweather.com", "/up"), ("id.billieweather.com", "/health"), ("web-68wd.onrender.com", "/up")},
                         {(c["monitoredResource"]["labels"]["host"], c["httpCheck"]["path"]) for c in checks})
        self.assertTrue(all(c["httpCheck"]["useSsl"] and c["httpCheck"]["validateSsl"] for c in checks))
        policies = [p for u, p in posts if u.endswith("/alertPolicies")]
        self.assertEqual(5, len(policies))
        channel_name = "projects/billieweather/notificationChannels/id1"
        self.assertTrue(all(p["notificationChannels"] == [channel_name] for p in policies))
        uptime_filter = policies[0]["conditions"][0]["conditionThreshold"]["filter"]
        self.assertIn('metric.label.check_id="id2"', uptime_filter)
        errors = {p["displayName"]: p["conditions"][0]["conditionThreshold"] for p in policies if "5xx" in p["displayName"]}
        self.assertEqual({"BillieWeather 5xx ratio: billie-prod-rails", "BillieWeather 5xx ratio: billie-prod-identity"}, set(errors))
        rails = errors["BillieWeather 5xx ratio: billie-prod-rails"]
        self.assertIn('response_code_class="5xx"', rails["filter"])
        self.assertNotIn("5xx", rails["denominatorFilter"])
        self.assertIn('service_name="billie-prod-rails"', rails["denominatorFilter"])
        self.assertEqual(0.05, rails["thresholdValue"])

    def test_apply_is_idempotent(self):
        fake = FakeMonitoring()
        run(["--email", "ops@example.com", "--apply"], fake)
        before = len(fake.posts())
        code, out = run(["--email", "ops@example.com", "--apply"], fake)
        self.assertEqual(0, code)
        self.assertEqual(before, len(fake.posts()))
        self.assertIn("created 0, existing 7", out)

    def test_existing_check_is_reused_by_its_policy(self):
        existing = {"uptimeCheckConfigs": [{"displayName": "BillieWeather uptime api",
                                            "name": "projects/billieweather/uptimeCheckConfigs/keep-me"}]}
        fake = FakeMonitoring(existing)
        code, _out = run(["--email", "ops@example.com", "--apply"], fake)
        self.assertEqual(0, code)
        filters = [p["conditions"][0]["conditionThreshold"]["filter"] for u, p in fake.posts() if u.endswith("/alertPolicies")]
        self.assertTrue(any('check_id="keep-me"' in f for f in filters))
        self.assertEqual(1, sum(1 for u, _p in fake.posts() if u.endswith("/uptimeCheckConfigs")))

    def test_rejects_bad_email_and_conflicting_flags(self):
        fake = FakeMonitoring()
        self.assertEqual(1, run(["--email", "not an address"], fake)[0])
        self.assertEqual(1, run(["--email", "ops@example.com", "--apply", "--offline"], fake)[0])
        self.assertEqual([], fake.calls)

    def test_api_error_fails_without_body(self):
        fake = FakeMonitoring(fail_post=403)
        code, out = run(["--email", "ops@example.com", "--apply"], fake)
        self.assertEqual(1, code)
        self.assertIn("HTTP 403", out)

    def test_no_hard_coded_recipient(self):
        source = Path(monitoring.__file__).read_text()
        self.assertNotRegex(source, r"@billieweather\.com")


if __name__ == "__main__":
    unittest.main()
