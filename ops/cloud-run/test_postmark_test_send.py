"""Mocked tests for postmark_test_send.py: no Secret Manager or Postmark call is made."""
import contextlib
import io
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import postmark_test_send as pts  # noqa: E402

TOKEN = "synthetic-server-token-value"
SENDER = "BillieWeather <noreply@billieweather.com>"


class FakePostmark:
    def __init__(self, send=(200, {"ErrorCode": 0, "MessageID": "msg-1"}), details=None,
                 stream=(200, {"ID": "outbound", "Name": "Default Transactional Stream",
                               "MessageStreamType": "Transactional"})):
        self.send, self.details, self.stream, self.calls = send, list(details or []), stream, []

    def __call__(self, url, method, payload, headers):
        self.calls.append((url, method, payload, headers))
        if url.endswith("/email"):
            return self.send
        if "/message-streams/" in url:
            return self.stream
        return self.details.pop(0) if self.details else (200, {"MessageEvents": []})


def run(argv=(), fake=None, versions=(3, 2), sender=SENDER):
    out = io.StringIO()
    values = {"billie-prod-postmark-token": TOKEN, "billie-prod-mail-from": sender}
    with mock.patch.object(pts, "latest_enabled", side_effect=list(versions)), \
            mock.patch.object(pts, "secret_value", side_effect=lambda name, _v: values[name]), \
            contextlib.redirect_stdout(out):
        code = pts.main(list(argv), fetch=fake, sleep=lambda _s: None)
    return code, out.getvalue()


class PostmarkTestSend(unittest.TestCase):
    def test_pending_without_secret_versions(self):
        code, out = run(versions=(None, 2), fake=FakePostmark())
        self.assertEqual(2, code)
        self.assertIn("PENDING", out)

    def test_delivered_and_secrets_never_printed(self):
        fake = FakePostmark(details=[(200, {"MessageEvents": [{"Type": "Transient"}]}),
                                     (200, {"Status": "Sent", "MessageEvents": [{"Type": "Delivered"}]})])
        code, out = run(fake=fake)
        self.assertEqual(0, code)
        self.assertIn("delivered", out)
        self.assertNotIn(TOKEN, out)
        self.assertIn("/message-streams/outbound", fake.calls[0][0])
        url, method, payload, headers = fake.calls[1]
        self.assertEqual(("https://api.postmarkapp.com/email", "POST"), (url, method))
        self.assertEqual(TOKEN, headers["X-Postmark-Server-Token"])
        self.assertEqual(SENDER, payload["From"])
        self.assertEqual("admin@billieweather.com", payload["To"])
        self.assertEqual("release-test", payload["Tag"])
        self.assertEqual("None", payload["TrackLinks"])
        self.assertIn("synthetic", payload["TextBody"])
        self.assertEqual("Verify your BillieWeather account", payload["Subject"])
        self.assertEqual("outbound", payload["MessageStream"])
        self.assertIn("https://billieweather.com/release-test/verify?token=", payload["HtmlBody"])
        self.assertIn("/messages/outbound/msg-1/details", fake.calls[2][0])

    def test_bare_sender_gets_brand_display_name(self):
        fake = FakePostmark(details=[(200, {"MessageEvents": [{"Type": "Delivered",
                                                               "Details": {"DeliveryMessage": "250 2.0.0 Ok\n queued"}}]})])
        code, out = run(fake=fake, sender="noreply@billieweather.com")
        self.assertEqual(0, code)
        self.assertEqual("BillieWeather <noreply@billieweather.com>", fake.calls[1][2]["From"])
        self.assertIn("receiving server: 250 2.0.0 Ok queued", out)

    def test_non_transactional_stream_refuses_to_send(self):
        fake = FakePostmark(stream=(200, {"ID": "outbound", "MessageStreamType": "Broadcasts"}))
        code, out = run(fake=fake)
        self.assertEqual(1, code)
        self.assertEqual(1, len(fake.calls))

    def test_bounce_fails(self):
        code, out = run(fake=FakePostmark(details=[(200, {"MessageEvents": [{"Type": "Bounced"}]})]))
        self.assertEqual(1, code)
        self.assertIn("bounced", out)

    def test_send_rejection_fails_without_echoing_body(self):
        fake = FakePostmark(send=(422, {"ErrorCode": 400, "Message": f"echo {TOKEN}"}))
        code, out = run(fake=fake)
        self.assertEqual(1, code)
        self.assertNotIn(TOKEN, out)
        self.assertEqual(2, len(fake.calls))

    def test_timeout(self):
        code, out = run(["--wait", "0"], fake=FakePostmark())
        self.assertEqual(3, code)
        self.assertIn("TIMEOUT", out)

    def test_refuses_outside_recipient_and_foreign_sender(self):
        fake = FakePostmark()
        self.assertEqual(1, run(["--to", "someone@example.com"], fake=fake)[0])
        self.assertEqual(1, run(fake=fake, sender="noreply@example.com")[0])
        self.assertEqual([], fake.calls)


if __name__ == "__main__":
    unittest.main()
