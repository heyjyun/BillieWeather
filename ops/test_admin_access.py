"""ops/admin_access.py: administrator access release verification (fakes only, no network or database)."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import admin_access as aa  # noqa: E402

UID = "22aeef3a-184c-4609-80f8-01917b26d94a"


def gcloud_with(env):
    def gcloud(*args):
        if args[1] == "services":
            return {"status": {"traffic": [{"percent": 100, "revisionName": "billie-prod-rails-00022"}]}}
        return {"spec": {"containers": [{"env": [{"name": k, "value": v} for k, v in env.items()]}]}}
    return gcloud


class FakeClient:
    def __init__(self, responses):
        self.responses, self.calls = responses, []

    def request(self, path, data=None):
        self.calls.append((path, data))
        return self.responses[(path, data is not None)]


SIGN_IN = (302, "https://billieweather.com/users/sign_in", "")


class AdminAccessTest(unittest.TestCase):
    def test_admin_paths_come_from_the_feature_manifest(self):
        paths = dict(aa.admin_paths())
        self.assertEqual(paths["/supportadmin"], "redirect_sign_in")
        self.assertEqual(paths["/demo-studio"], 404)

    def test_live_env_needs_exactly_the_reviewed_list(self):
        self.assertEqual(aa.check_live_env("prod", gcloud_with({"BILLIE_ADMIN_OWNER_IDS": UID}))[0], [])
        problems, _ = aa.check_live_env("prod", gcloud_with({}))  # the 2026-12-04 state
        self.assertEqual(problems, ["live env: billie-prod-rails-00022 BILLIE_ADMIN_OWNER_IDS missing"])
        problems, _ = aa.check_live_env("prod", gcloud_with({"BILLIE_ADMIN_OWNER_IDS": "67666bac-887e-4be1-87f1-aa2b582092a9"}))
        self.assertIn("different", problems[0])

    def test_identities_must_all_exist(self):
        self.assertEqual(aa.check_identities("prod", lambda q: "1\n")[0], [])
        self.assertTrue(aa.check_identities("prod", lambda q: "0\n")[0])

    def test_anonymous_admin_requests_are_refused_never_served(self):
        paths = aa.admin_paths()
        ok = FakeClient({(p, False): SIGN_IN if e == "redirect_sign_in" else (404, "", "") for p, e in paths})
        self.assertEqual(aa.check_anonymous(ok, paths)[0], [])
        served = FakeClient({(p, False): (200, "", "") for p, _ in paths})
        self.assertEqual(len(aa.check_anonymous(served, paths)[0]), len(paths))

    def test_an_ordinary_signed_in_user_gets_404_on_every_admin_page(self):
        paths = aa.admin_paths()
        responses = {("/", False): (200, "", '<meta name="csrf-token" content="tok&amp;en">'),
                     ("/demo", True): (302, "https://billieweather.com/app", ""), ("/app", False): (200, "", "")}
        client = FakeClient({**responses, **{(p, False): (404, "", "") for p, _ in paths}})
        problems, passed = aa.check_ordinary_session(client, paths)
        self.assertEqual(problems, [])
        self.assertEqual(client.calls[1], ("/demo", {"authenticity_token": "tok&en"}))
        leaked = FakeClient({**responses, **{(p, False): (200, "", "") for p, _ in paths}})
        self.assertEqual(len(aa.check_ordinary_session(leaked, paths)[0]), len(paths))
        limited = FakeClient({**responses, ("/demo", True): (302, "https://billieweather.com/", "")})
        self.assertIn("POST /demo", aa.check_ordinary_session(limited, paths)[0][0])


if __name__ == "__main__":
    unittest.main()
