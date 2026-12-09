#!/usr/bin/env python3
"""Read-only check that a Cloud Run service serves an image built from a composite release tree.

    standby_verify.py verify <tree-id> [--expect-traffic N]      serving digest == digest of tag <tree-id>, settled, N% traffic

ops/cloud-run/release_verify.py cannot do this today: baselines()/newest() order the digest's 40-hex tags with `git log` and
`merge-base --is-ancestor`, and build-release.sh requires commits that are ancestors of main, so a tree id (not a commit) is
skipped and baselines() raises. This script reuses its read-only helpers (live_state, tags_for_digest, tag_digest) and applies the
rule that holds for a composite: the image serving must be the image tagged with the tree id. It never changes anything."""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

CLOUD_RUN = Path(__file__).resolve().parents[3] / "ops" / "cloud-run"


def load_release_verify():
    sys.path.insert(0, str(CLOUD_RUN))
    import release_verify  # noqa: E402
    return release_verify


def verify_composite(tree: str, get, rv=None, traffic: int = 100) -> dict:
    """Raises RuntimeError unless both services serve the images tagged <tree> on a settled revision with `traffic`%."""
    if not re.fullmatch(r"[0-9a-f]{40}", tree):
        raise ValueError("tree id must be 40 hex")
    rv = rv or load_release_verify()
    record, problems = {"release": tree, "services": {}}, []
    for kind in rv.SERVICES:
        st = rv.live_state(kind, get)
        expected = rv.tag_digest(kind, tree, get)
        tags = rv.tags_for_digest(kind, st["digest"], get) if st["digest"] else []
        st.update(expected_digest=expected, digest_tags=tags)
        if not st["settled"]:
            problems.append("%s: latest created revision is not the ready revision %s" % (kind, st["revision"]))
        if st["traffic"] != traffic:
            problems.append("%s: %s%% of traffic on %s (expected %s%%)" % (kind, st["traffic"], st["revision"], traffic))
        if st["digest"] != expected:
            problems.append("%s: serving %s but tag %s is %s" % (kind, st["digest"][:19], tree[:12], expected[:19]))
        if tree not in tags:
            problems.append("%s: serving digest is not tagged %s" % (kind, tree[:12]))
        record["services"][kind] = st
    if problems:
        raise RuntimeError("composite release %s not serving: %s" % (tree[:12], "; ".join(problems)))
    return record


def main(argv) -> int:
    if len(argv) < 3 or argv[1] != "verify":
        print(__doc__)
        return 2
    rv = load_release_verify()
    from deploy_dev import request, token
    headers = {"Authorization": "Bearer " + token("access"), "x-goog-user-project": rv.PROJECT}
    traffic = int(argv[argv.index("--expect-traffic") + 1]) if "--expect-traffic" in argv else 100
    try:
        print(json.dumps(verify_composite(argv[2], lambda url: request(url, headers), rv, traffic), indent=2))
        return 0
    except (RuntimeError, ValueError) as e:
        print(e, file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.path.insert(0, str(CLOUD_RUN))
    sys.exit(main(sys.argv))
