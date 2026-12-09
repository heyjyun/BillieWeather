#!/usr/bin/env python3
"""Compose the local-first Production release tree: base commit + overlay commits + infrastructure tooling.

    compose.py compose [--manifest overlay.json] [--out DIR] [--tarball FILE] [--tooling-commit C] [--allow-schema] [--json]
    compose.py verify  DIR            re-hash a materialized release directory and compare with its RELEASE id

Method (no refs, no worktrees, nothing written to the repository):
  1. a scratch bare git directory borrows the repository's objects (objects/info/alternates) and has its own index;
  2. `read-tree <base>` fills that index; each overlay is `git diff --binary <o>^ <o> -- . :(exclude)<glob>` piped into
     `git apply --cached`; the tooling directory is replaced by `<tooling-commit>:ops/local-production` minus its excludes;
  3. `git write-tree` gives the TREE id, which is the release id (40 hex, so deploy.py accepts it). The same inputs always
     give the same id; RELEASE (built_at, main_head_at_build, ...) is written next to the tree and is not part of it.
Refuses when an overlay touches a schema path (db/, Identity migrations) unless --allow-schema or the manifest allows it, and
refuses when the composite's schema paths differ from the base's. Python 3.9+ stdlib only."""
from __future__ import annotations

import argparse
import datetime
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
DEFAULT_MANIFEST = HERE / "overlay.json"
HEX40 = re.compile(r"[0-9a-f]{40}")


class ComposeError(Exception):
    pass


def repo_root() -> Path:
    r = subprocess.run(["git", "-C", str(HERE), "rev-parse", "--show-toplevel"], stdout=subprocess.PIPE,
                       stderr=subprocess.PIPE, universal_newlines=True)
    if r.returncode != 0:
        raise ComposeError("not inside a git repository")
    return Path(r.stdout.strip())


class Git:
    """git with a scratch GIT_DIR/GIT_INDEX_FILE: the repository's refs, index and object store are never written."""

    def __init__(self, scratch: Path, repo: Path):
        common = subprocess.run(["git", "-C", str(repo), "rev-parse", "--git-common-dir"], stdout=subprocess.PIPE,
                                universal_newlines=True, check=True).stdout.strip()
        common_path = Path(common) if os.path.isabs(common) else repo / common
        self.gitdir = scratch / "git"
        subprocess.run(["git", "init", "--bare", "-q", str(self.gitdir)], check=True)
        (self.gitdir / "objects" / "info").mkdir(parents=True, exist_ok=True)
        (self.gitdir / "objects" / "info" / "alternates").write_text(str((common_path / "objects").resolve()) + "\n")
        self.work = scratch / "wt"          # empty: only the index is ever used, files are never checked out
        self.work.mkdir()
        self.env = dict(os.environ, GIT_DIR=str(self.gitdir), GIT_WORK_TREE=str(self.work), GIT_INDEX_FILE=str(scratch / "index"),
                        GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL="/dev/null", GIT_OPTIONAL_LOCKS="0")
        for k in ("GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"):
            self.env.pop(k, None)
        self.repo_head = None

    def run(self, *args, input=None, check=True, text=True, cwd=None):
        r = subprocess.run(["git"] + list(args), env=self.env, input=input, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                           universal_newlines=text, cwd=str(cwd or self.work))
        if check and r.returncode != 0:
            err = r.stderr if text else r.stderr.decode("utf-8", "replace")
            raise ComposeError("git %s failed: %s" % (" ".join(args[:3]), err.strip()[:400]))
        return r

    def out(self, *args, **kw) -> str:
        return self.run(*args, **kw).stdout.strip()


def pathspec_exclude(entry: str) -> str:
    e = entry.rstrip("/")
    return ":(exclude)%s" % e if entry.endswith("/") or not any(ch in e for ch in "*?[") else ":(exclude,glob)%s" % e


def under(path: str, prefix: str) -> bool:
    prefix = prefix.rstrip("/")
    return path == prefix or path.startswith(prefix + "/")


def resolve(g: Git, ref: str, what: str) -> str:
    r = g.run("rev-parse", "--verify", "--quiet", ref + "^{commit}", check=False)
    sha = r.stdout.strip()
    if r.returncode != 0 or not HEX40.fullmatch(sha):
        raise ComposeError("%s %r is not a commit in this repository" % (what, ref))
    return sha


def changed_paths(g: Git, a: str, b: str) -> list:
    return [p for p in g.out("diff-tree", "-r", "--name-only", "--no-renames", "-z", a, b).split("\0") if p]


def compose(manifest_path: Path, tooling_commit=None, allow_schema=False, repo=None, check_expected=True) -> dict:
    """Returns {tree, base, overlays, tooling, ..., scratch, git} (caller removes `scratch`)."""
    repo = Path(repo) if repo else repo_root()
    m = json.loads(manifest_path.read_text())
    scratch = Path(tempfile.mkdtemp(prefix="billie-compose-"))
    try:
        g = Git(scratch, repo)
        base = resolve(g, m["base"], "base")
        overlays = [resolve(g, o, "overlay") for o in m.get("overlays", [])]
        tool = m.get("tooling") or {}
        tool_commit = resolve(g, tooling_commit or tool["commit"], "tooling commit") if tool else None
        allow = bool(allow_schema or m.get("allow_schema_change"))
        schema_paths = m.get("schema_paths", [])
        excl = [pathspec_exclude(e) for e in m.get("overlay_exclude", [])]
        main_head = subprocess.run(["git", "-C", str(repo), "rev-parse", "--verify", "--quiet", "refs/heads/main"], stdout=subprocess.PIPE,
                                   universal_newlines=True).stdout.strip() or None
        base_tree = g.out("rev-parse", base + "^{tree}")

        g.run("read-tree", base)
        overlay_files, overlay_info = {}, []
        for o in overlays:
            parents = g.out("rev-list", "--parents", "-n", "1", o).split()[1:]
            if len(parents) != 1:
                raise ComposeError("overlay %s is not a single-parent commit" % o[:12])
            names = [p for p in g.out("diff", "--name-only", "--no-renames", "-z", o + "^", o, "--", ".", *excl).split("\0") if p]
            touched = [p for p in names if any(under(p, s) for s in schema_paths)]
            if touched and not allow:
                raise ComposeError("overlay %s touches schema path(s) %s; refused (Task 01 hold: no new migrations). "
                                   "Use --allow-schema only with an explicit decision" % (o[:12], ", ".join(touched[:5])))
            diff = g.run("diff", "--binary", "--full-index", o + "^", o, "--", ".", *excl, text=False).stdout
            if diff:
                r = g.run("apply", "--cached", "--whitespace=nowarn", input=diff, text=False, check=False)
                if r.returncode != 0:
                    raise ComposeError("overlay %s does not apply onto base %s: %s" %
                                       (o[:12], base[:12], r.stderr.decode("utf-8", "replace").strip()[:400]))
            for p in names:
                overlay_files[p] = o
            overlay_info.append({"commit": o, "subject": g.out("log", "-1", "--format=%s", o)[:120], "files": len(names)})

        tooling_paths = []
        if tool:
            tp = tool["path"].rstrip("/")
            g.run("rm", "--cached", "-r", "-q", "--ignore-unmatch", "--", tp)
            g.run("read-tree", "--prefix=%s/" % tp, "%s:%s" % (tool_commit, tp))
            for e in tool.get("exclude", []):
                g.run("rm", "--cached", "-r", "-q", "--ignore-unmatch", "--", e)
            tooling_paths = [p for p in g.out("ls-files", "-z", "--", tp).split("\0") if p]

        tree = g.out("write-tree")
        # Everything that differs from the base must be explained by an overlay or by the tooling directory.
        diffs = changed_paths(g, base, tree)
        tp_prefix = tool["path"] if tool else None
        unexplained = [p for p in diffs if not (tp_prefix and under(p, tp_prefix)) and p not in overlay_files]
        if unexplained:
            raise ComposeError("composite differs from base outside overlays/tooling: %s" % ", ".join(unexplained[:5]))
        # Schema identity: no new migrations or schema changes anywhere in the release.
        schema_diff = [p for p in diffs if any(under(p, s) for s in schema_paths)]
        if schema_diff and not allow:
            raise ComposeError("composite schema paths differ from base: %s" % ", ".join(schema_diff[:5]))
        schema_same = {}
        for s in schema_paths:
            a = g.run("rev-parse", "--verify", "--quiet", "%s:%s" % (base, s), check=False).stdout.strip()
            b = g.run("rev-parse", "--verify", "--quiet", "%s:%s" % (tree, s), check=False).stdout.strip()
            schema_same[s] = (a == b)
        if not allow and not all(schema_same.values()):
            raise ComposeError("schema paths not identical to base: %s" % schema_same)
        attrs = [p for p in g.out("ls-tree", "-r", "--name-only", tree).splitlines() if p.endswith(".gitattributes")]
        for a in attrs:
            body = g.out("cat-file", "-p", "%s:%s" % (tree, a))
            if re.search(r"export-(ignore|subst)", body):
                raise ComposeError("%s uses export-ignore/export-subst; git archive would not reproduce the tree" % a)
        expected = m.get("expected_tree")
        if check_expected and expected and expected != tree:
            raise ComposeError("composite tree is %s but the manifest pins expected_tree %s: inputs changed (review, then update the manifest)"
                               % (tree, expected))
        return {
            "tree": tree, "base": base, "base_tree": base_tree, "overlays": overlay_info, "main_head_at_build": main_head,
            "tooling": {"commit": tool_commit, "path": tp_prefix, "exclude": tool.get("exclude", []), "files": len(tooling_paths)} if tool else None,
            "overlay_files": sorted(overlay_files), "overlay_excluded": m.get("overlay_exclude", []),
            "tooling_changed_vs_base": sum(1 for p in diffs if tp_prefix and under(p, tp_prefix)),
            "schema_identical_to_base": {"paths": schema_same, "allowed_change": allow},
            "scratch": scratch, "git": g,
        }
    except BaseException:
        shutil.rmtree(str(scratch), ignore_errors=True)
        raise


def materialize(res: dict, out_dir: Path) -> Path:
    """git archive of the tree into out_dir/<tree>, plus RELEASE. Atomic: written to .partial then renamed."""
    g, tree = res["git"], res["tree"]
    dest = out_dir / tree
    if dest.exists():
        shutil.rmtree(str(dest))
    part = out_dir / (tree + ".partial")
    shutil.rmtree(str(part), ignore_errors=True)
    part.mkdir(parents=True)
    a = subprocess.Popen(["git", "archive", "--format=tar", tree], env=g.env, stdout=subprocess.PIPE)
    t = subprocess.run(["tar", "-x", "-C", str(part)], stdin=a.stdout)
    a.stdout.close()
    if a.wait() != 0 or t.returncode != 0:
        shutil.rmtree(str(part), ignore_errors=True)
        raise ComposeError("git archive failed")
    release = {
        "sha": tree, "kind": "composite-tree", "base": res["base"], "base_tree": res["base_tree"],
        "overlays": [o["commit"] for o in res["overlays"]], "overlay_files": res["overlay_files"],
        "overlay_excluded": res["overlay_excluded"], "tooling": res["tooling"],
        "schema_identical_to_base": res["schema_identical_to_base"],
        "main_head_at_build": res["main_head_at_build"],
        "built_at": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }
    (part / "RELEASE").write_text(json.dumps(release, indent=2, sort_keys=True) + "\n")
    os.rename(str(part), str(dest))
    return dest


def tree_of_dir(directory: Path, repo: Path) -> str:
    """The git tree id of a materialized directory (RELEASE excluded), computed in a scratch repository."""
    scratch = Path(tempfile.mkdtemp(prefix="billie-verify-"))
    try:
        g = Git(scratch, repo)
        env = dict(g.env, GIT_WORK_TREE=str(directory))
        base = ["git", "-c", "core.autocrlf=false", "-c", "core.safecrlf=false", "-c", "core.fileMode=true"]
        r = subprocess.run(base + ["add", "-f", "--", ".", ":(exclude)RELEASE"], env=env, cwd=str(directory),
                           stdout=subprocess.PIPE, stderr=subprocess.PIPE, universal_newlines=True)
        if r.returncode != 0:
            raise ComposeError("hashing %s failed: %s" % (directory, r.stderr.strip()[:300]))
        return g.out("write-tree")
    finally:
        shutil.rmtree(str(scratch), ignore_errors=True)


def verify_dir(directory: Path, repo=None) -> dict:
    rel = json.loads((directory / "RELEASE").read_text())
    got = tree_of_dir(directory, Path(repo) if repo else repo_root())
    return {"dir": str(directory), "release_sha": rel.get("sha"), "computed_tree": got, "ok": got == rel.get("sha")}


# The Cloud Build source selection of ops/cloud-run/source.sh (kept in step by a test): only server/build inputs, no dotenv or key files.
SOURCE_PATHS = [".ruby-version", ".yarnrc.yml", "Gemfile", "Gemfile.lock", "Rakefile", "config.ru", "package.json", "yarn.lock",
                "esbuild.config.js", "postcss.config.js", "postcss_mailer_config", "tailwind.config.js",
                "docs/legal/PRIVACY_POLICY.md", "docs/legal/TERMS_OF_SERVICE.md",
                "app", "bin", "config", "db", "lib", "public", "vendor/assets", "vendor/demo_studio_library", "packages",
                "services/identity-api/identity_api", "services/identity-api/pyproject.toml", "services/identity-api/uv.lock", "ops/cloud-run"]
OCR_INPUTS = ["clients/universal/package.json", "clients/universal/package-lock.json", "clients/universal/ocrAssets.ts",
              "clients/universal/vite.rails-ocr.config.ts", "clients/universal/src/railsOcr.ts",
              "clients/universal/src/services/pdfText.ts", "clients/universal/src/services/ocr"]
SOURCE_EXCLUDES = [":(exclude,glob)**/.env*", ":(exclude,glob)**/*.key", ":(exclude)config/application.yml"]


def source_pathspecs(g: Git, tree: str) -> list:
    """Paths for `git archive`: source.sh's list, with the OCR client inputs only when the tree has them."""
    paths = list(SOURCE_PATHS)
    if g.run("cat-file", "-e", tree + ":clients/universal/vite.rails-ocr.config.ts", check=False).returncode == 0:
        paths = OCR_INPUTS + paths
    return paths


def write_tarball(res: dict, path: Path, source_only: bool = False) -> str:
    """Deterministic tar.gz of the tree (fixed mtime); returns its sha256. source_only: the Cloud Build source selection
    (ops/cloud-run/source.sh) instead of the whole tree."""
    import hashlib
    g = res["git"]
    spec = ["--"] + source_pathspecs(g, res["tree"]) + SOURCE_EXCLUDES if source_only else []
    r = subprocess.run(["git", "archive", "--format=tar.gz", "--mtime=2000-01-01T00:00:00Z", res["tree"]] + spec, env=g.env,
                       stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if r.returncode != 0:
        raise ComposeError("git archive tar.gz failed: " + r.stderr.decode()[:200])
    path.write_bytes(r.stdout)
    return hashlib.sha256(r.stdout).hexdigest()


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("compose")
    c.add_argument("--manifest", default=str(DEFAULT_MANIFEST))
    c.add_argument("--out", help="directory that receives <tree-id>/ (default: only compute and print the id)")
    c.add_argument("--tarball", help="also write a deterministic .tar.gz of the tree")
    c.add_argument("--source-tarball", help="also write the Cloud Build source tarball (ops/cloud-run/source.sh selection)")
    c.add_argument("--tooling-commit", help="override tooling.commit from the manifest")
    c.add_argument("--allow-schema", action="store_true", help="allow overlays that touch db/ or Identity migrations (explicit decision only)")
    c.add_argument("--no-expected-check", action="store_true", help="do not compare with expected_tree from the manifest (use to compute a new id)")
    c.add_argument("--json", action="store_true")
    v = sub.add_parser("verify")
    v.add_argument("dir")
    a = ap.parse_args(argv)
    try:
        if a.cmd == "verify":
            r = verify_dir(Path(a.dir))
            print(json.dumps(r))
            return 0 if r["ok"] else 1
        res = compose(Path(a.manifest), a.tooling_commit, a.allow_schema, check_expected=not a.no_expected_check)
        try:
            dest = materialize(res, Path(a.out)) if a.out else None
            sha256 = write_tarball(res, Path(a.tarball)) if a.tarball else None
            source_sha256 = write_tarball(res, Path(a.source_tarball), source_only=True) if a.source_tarball else None
            if dest:
                v = verify_dir(dest)
                if not v["ok"]:
                    raise ComposeError("materialized directory hashes to %s, expected %s" % (v["computed_tree"], res["tree"]))
            summary = {k: res[k] for k in ("tree", "base", "overlays", "tooling", "main_head_at_build", "schema_identical_to_base",
                                           "overlay_files", "tooling_changed_vs_base")}
            summary["dir"] = str(dest) if dest else None
            summary["tarball_sha256"] = sha256
            summary["source_tarball_sha256"] = source_sha256
        finally:
            shutil.rmtree(str(res["scratch"]), ignore_errors=True)
        if a.json:
            print(json.dumps(summary, indent=2, sort_keys=True))
        else:
            print("release id (tree): %s" % summary["tree"])
            print("base:      %s" % summary["base"])
            for o in summary["overlays"]:
                print("overlay:   %s  %s (%d files)" % (o["commit"], o["subject"][:60], o["files"]))
            t = summary["tooling"]
            if t:
                print("tooling:   %s:%s (%d files, %d differ from base)" % (t["commit"][:12], t["path"], t["files"], summary["tooling_changed_vs_base"]))
            print("schema paths identical to base: %s" % all(summary["schema_identical_to_base"]["paths"].values()))
            if dest:
                print("materialized: %s (verified: directory re-hashes to the id)" % dest)
        return 0
    except ComposeError as e:
        print("compose: %s" % e, file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
