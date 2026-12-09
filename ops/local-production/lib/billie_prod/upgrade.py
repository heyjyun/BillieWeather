"""upgrade: move local Production (and its standby) to a new release commit.

    billie-production upgrade --sha S              plan only (same as --dry-run); changes nothing
    billie-production upgrade --sha S --apply      execute the LOCAL steps; rolls back on failure
    ... --neon                                     also run `ops/release.sh migrate S` for the Neon standby (owner-authorized)

The plan always covers: migration safety (ops/migration_safety.rb for Rails migrations, a destructive-statement scan for
Identity migrations, ops/release_policy.py classify), a fresh verified backup, deploy S into releases/, migrations on the
local database, the same migrations on the Neon standby (neon_sync's schema fingerprint gate must keep passing), health,
and Cloud Run images only when their inputs changed (ops/cloud-run/build-release.sh --plan). Cloud builds and deploys are
NEVER run by this command; the plan prints the ops/release.sh commands for the owner.
Rollback: schema changes are additive, so older code runs on the new schema; failure after the switch swaps `current` back.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from . import common as c
from . import deploy, schema_compat, services

DESTRUCTIVE_SQL = re.compile(r"\b(DROP\s+(TABLE|COLUMN|INDEX|SCHEMA|CONSTRAINT)|RENAME|TRUNCATE|DELETE\s+FROM|ALTER\s+COLUMN\s+\S+\s+(TYPE|SET\s+NOT\s+NULL)|UPDATE\s+\S+\s+SET)\b", re.I)


def git(*a):
    r = c.run(["git", "-C", str(c.REPO_ROOT)] + list(a))
    return (r.stdout or "").strip() if r is not None and r.returncode == 0 else None


def changed_files(base, sha):
    if not base:
        return None
    out = git("diff", "--name-status", "--no-renames", base, sha)
    if out is None:
        return None
    rows = []
    for line in out.splitlines():
        st, _, path = line.partition("\t")
        rows.append((st[:1], path))
    return rows


def _ruby_cmd():
    rv = c.ruby_version()
    rt = c.base() / "runtime" / "ruby" / "bin" / "ruby"
    if rt.exists():
        return [str(rt)]
    mise = c.mise_bin()
    if mise and rv and c.out([mise, "where", "ruby@" + rv]):
        return [mise, "exec", "ruby@" + rv, "--", "ruby"]
    return None


def check_rails_migrations(sha, files):
    """Run ops/migration_safety.rb on the new/modified migration files as they are at `sha`."""
    if not files:
        return {"checked": [], "verdict": "none"}
    ruby = _ruby_cmd()
    if not ruby:
        return {"checked": files, "verdict": "unchecked", "reason": "no ruby (mise install ruby@%s)" % c.ruby_version()}
    tmp = Path(tempfile.mkdtemp(prefix="upgrade-mig-"))
    try:
        paths = []
        for f in files:
            body = subprocess.run(["git", "-C", str(c.REPO_ROOT), "show", "%s:%s" % (sha, f)], stdout=subprocess.PIPE).stdout
            p = tmp / Path(f).name
            p.write_bytes(body)
            paths.append(str(p))
        r = subprocess.run(ruby + [str(c.REPO_ROOT / "ops" / "migration_safety.rb")] + paths, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, universal_newlines=True, cwd=str(tmp))
        lines = [l.replace(str(tmp) + "/", "") for l in (r.stdout or "").strip().splitlines()]
        verdict = "additive" if r.returncode == 0 else ("review" if r.returncode == 1 else "unchecked")
        return {"checked": files, "verdict": verdict, "detail": lines}
    finally:
        shutil.rmtree(str(tmp), ignore_errors=True)


def check_identity_migrations(sha, files):
    problems = []
    for f in files:
        body = (git("show", "%s:%s" % (sha, f)) or "")
        hits = sorted({m.group(0).upper() for m in DESTRUCTIVE_SQL.finditer(body)})
        if hits:
            problems.append("%s: %s" % (f, ", ".join(hits)))
    return {"checked": files, "verdict": "review" if problems else ("additive" if files else "none"), "detail": problems}


def classify(sha, base):
    if not base:
        return {"class": "database", "reasons": ["no local release recorded yet"]}
    r = c.run([sys.executable, "-B", str(c.REPO_ROOT / "ops" / "release_policy.py"), "classify", sha, "--base", base, "--json"])
    try:
        return json.loads(r.stdout.strip().splitlines()[-1])
    except (ValueError, IndexError, AttributeError):
        return {"class": "unknown", "reasons": [(r.stdout or "").strip()[-200:]]}


def image_plan(sha, args, cur):
    st_file = c.base() / "state" / "cloud-images.json"
    prev = {}
    try:
        prev = json.loads(st_file.read_text())
    except (OSError, ValueError):
        pass
    rails_prev = getattr(args, "rails_image_commit", None) or prev.get("rails") or cur
    ident_prev = getattr(args, "identity_image_commit", None) or prev.get("identity") or cur
    if not rails_prev or not ident_prev:
        return {"known": False, "reason": "no previous image commits (state/cloud-images.json or --rails-image-commit/--identity-image-commit)"}
    r = c.run(["bash", str(c.REPO_ROOT / "ops" / "cloud-run" / "build-release.sh"), sha, rails_prev, ident_prev, "--plan"])
    if r is None or r.returncode != 0:
        return {"known": False, "reason": (r.stdout or "").strip()[-200:] if r else "failed", "baseline_rails": rails_prev, "baseline_identity": ident_prev}
    sel = dict(l.split() for l in r.stdout.strip().splitlines() if len(l.split()) == 2)
    return {"known": True, "baseline_rails": rails_prev, "baseline_identity": ident_prev, "rails_image_commit": sel.get("rails"), "identity_image_commit": sel.get("identity"),
            "rails_rebuild": sel.get("rails") != rails_prev, "identity_rebuild": sel.get("identity") != ident_prev, "baseline_is_guess": not (getattr(args, "rails_image_commit", None) or prev.get("rails"))}


def migrate_cmd(rel: Path):
    rt = c.base() / "runtime"
    port = os.environ.get("BILLIE_PROD_PG_PORT", "5433")
    db = os.environ.get("BILLIE_PROD_DB_NAME", "billie_production")
    env = deploy._ruby_env(rel)
    owner_side = hasattr(c, "migrator_pgpass")      # new layout: migrator credentials are owner-only, migrations run as the owner
    pgpass = c.migrator_pgpass() if owner_side else c.base() / "state" / "pgpass"
    env.update({"RAILS_ENV": "production", "SECRET_KEY_BASE_DUMMY": "1", "PGPASSFILE": str(pgpass),
                "DATABASE_URL": "postgresql://billie_migrator@127.0.0.1:%s/%s" % (port, db)})
    pre = ["sudo", "-n", "-u", c.SERVICE_USER, "env"] + ["%s=%s" % kv for kv in env.items() if kv[0] != "PATH"] + ["PATH=" + env["PATH"]] if (c.is_default_base() and not owner_side) else None
    cmd = [str(rt / "ruby" / "bin" / "bundle"), "exec", "rails", "db:migrate"]
    return (pre + cmd) if pre else cmd, env


def build_plan(ctx, args):
    sha = deploy.resolve_sha(args.sha)
    st = deploy.load_state()
    cur = st.get("current")
    files = changed_files(cur, sha)
    rails_m = [p for s, p in (files or []) if s in "AM" and re.fullmatch(r"db/migrate/\d+_.*\.rb", p)]
    ident_m = [p for s, p in (files or []) if s in "AM" and re.fullmatch(r"services/identity-api/identity_api/migrations/.+", p)]
    other_db = [p for s, p in (files or []) if p in ("db/schema.rb", "ops/cloud-run/runtime-grants.sql") or p.startswith("db/data/")]
    safety = {"rails": check_rails_migrations(sha, rails_m), "identity": check_identity_migrations(sha, ident_m)}
    needs_review = [k for k, v in safety.items() if v["verdict"] in ("review", "unchecked")]
    images = image_plan(sha, args, cur)
    pol = classify(sha, cur)
    migrations = bool(rails_m or ident_m)
    rel = c.base() / "releases" / sha
    mig_cmd, _ = migrate_cmd(rel)
    standby_plan = bool(getattr(args, "neon", False))
    refusals = schema_compat.gate_migrations(safety, migrations, standby_plan)
    schema = schema_plan(sha, images, migrations, standby_plan)
    steps = [
        {"id": "gate", "title": "migration safety gate", "detail": "rails=%s identity=%s policy=%s" % (safety["rails"]["verdict"], safety["identity"]["verdict"], pol.get("class"))},
        {"id": "backup", "title": "fresh encrypted, restore-verified backup", "cmd": "billie-production backup", "mutates": True},
        {"id": "deploy", "title": "install %s into releases/ (previous kept for rollback)" % sha[:12], "cmd": "billie-production deploy --sha %s" % sha, "mutates": True},
        {"id": "migrate-local", "title": "Rails migrations on local Production" if migrations else "no migrations to run (schema check only)",
         "cmd": " ".join(shlex_quote(x) for x in mig_cmd), "mutates": True, "skip": not rails_m},
        {"id": "migrate-neon", "title": "apply the same migrations to the Neon standby (neon_sync's fingerprint gate and standby_schema_ok need equal schemas)",
         "cmd": "ops/release.sh migrate %s   (needs release.sh gates preflight..rehearse passed; owner-authorized Production operation)" % sha,
         "mutates": True, "owner": True, "skip": not migrations, "only_with": "--neon"},
        {"id": "restart", "title": "restart rails, identity, worker, scheduler", "cmd": "billie-production restart rails identity worker scheduler", "mutates": True},
        {"id": "health", "title": "health: postgres, rails /up, identity /health", "cmd": "billie-production health"},
        {"id": "standby-check", "title": "verify schema compatibility: local database = this release's migrations = Neon standby (unverifiable = not compatible)",
         "cmd": "schema_compat.py compare --expected-sha %s   (identity venv python; BILLIE_SCHEMA_STANDBY_URL or BILLIE_SYNC_TARGET_URL names Neon)" % sha},
    ]
    cloud = []
    if images.get("known") and (images.get("rails_rebuild") or images.get("identity_rebuild")):
        cloud = ["ops/release.sh preflight %s" % sha, "ops/release.sh regression %s" % sha, "ops/release.sh backup %s" % sha, "ops/release.sh rehearse %s" % sha,
                 "ops/cloud-run/build-release.sh %s %s %s   (builds only: %s)" % (sha, images["baseline_rails"], images["baseline_identity"],
                                                                                    ", ".join(n for n, f in (("rails", images["rails_rebuild"]), ("identity", images["identity_rebuild"])) if f)),
                 "ops/release.sh deploy %s   (Cloud Run standby revisions; owner-authorized Production operation)" % sha]
    elif images.get("known"):
        cloud = ["(no Cloud Run build: image inputs unchanged; rails image stays %s, identity image %s)" % (images["rails_image_commit"][:12], images["identity_image_commit"][:12])]
    else:
        cloud = ["(image inputs unknown: %s)" % images.get("reason")]
    cloud.append("after ops/release.sh deploy: python3 ops/local-production/lib/billie_prod/schema_compat.py record-cloud "
                 "--rails-image-commit <sha> --identity-image-commit <sha>   (records the Cloud Run schema for the agent's gate)")
    return {"schema": schema, "refusals": refusals, "sha": sha, "current": cur, "changed_files": None if files is None else len(files), "rails_migrations": rails_m, "identity_migrations": ident_m,
            "other_database_paths": other_db, "safety": safety, "needs_review": needs_review, "policy": pol, "images": images, "steps": steps,
            "cloud_steps_manual": cloud, "rollback": "billie-production rollback --restart  (schema is additive; older code runs on it)"}


def schema_plan(sha, images, migrations, standby_plan):
    """What the schema looks like after this upgrade, and what the Cloud Run standby will lag behind on."""
    exp = schema_compat.expected_from_git(sha)
    out = {"release_complete": exp["complete"], "release_rails": exp["rails"], "release_identity": exp["identity"],
           "standby_migration_planned": standby_plan or not migrations, "warnings": []}
    if not exp["complete"]:
        out["warnings"].append("cannot read the migrations of the release: %s" % "; ".join(exp["problems"]))
        return out
    if images.get("known"):
        img = schema_compat.expected_from_git(images["rails_image_commit"], identity_sha=images["identity_image_commit"])
        out["cloud_image_matches_release"] = bool(img["complete"] and img["rails"]["digest"] == exp["rails"]["digest"]
                                                  and img["identity"]["digest"] == exp["identity"]["digest"])
        if not out["cloud_image_matches_release"]:
            out["warnings"].append("the Cloud Run images (rails %s, identity %s) expect a different schema than this release: "
                                   "failover promotion stays refused until the images are rebuilt and deployed and "
                                   "`schema_compat.py record-cloud` records them" % (images["rails_image_commit"][:12], images["identity_image_commit"][:12]))
    else:
        out["cloud_image_matches_release"] = None
        out["warnings"].append("Cloud Run image commits unknown: image schema compatibility cannot be checked")
    return out


def shlex_quote(s):
    import shlex
    return shlex.quote(str(s))


def print_plan(ctx, p):
    ctx.say("upgrade plan: %s -> %s (%s files changed)" % ((p["current"] or "none")[:12], p["sha"][:12], p["changed_files"]))
    ctx.say("  database: %s; rails migrations %d, identity migrations %d, other db paths %d" % (p["policy"].get("class"), len(p["rails_migrations"]), len(p["identity_migrations"]), len(p["other_database_paths"])))
    for k, v in p["safety"].items():
        ctx.say("  safety %-8s %s %s" % (k, v["verdict"], ("(" + "; ".join(v.get("detail") or [v.get("reason", "")]) + ")") if v["verdict"] in ("review", "unchecked") else ""))
    for i, s in enumerate(p["steps"], 1):
        flag = " [skip: nothing to do]" if s.get("skip") else (" [only with %s]" % s["only_with"] if s.get("only_with") else "")
        ctx.say("  %d. %s%s" % (i, s["title"], flag))
        if s.get("cmd"):
            ctx.say("       $ " + s["cmd"])
    for line in p["schema"]["warnings"]:
        ctx.say("  schema warning: " + line)
    for line in p["refusals"]:
        ctx.say("  REFUSED: " + line)
    ctx.say("  Cloud Run (never run by this command):")
    for line in p["cloud_steps_manual"]:
        ctx.say("       $ " + line if not line.startswith("(") else "       " + line)
    ctx.say("  rollback: " + p["rollback"])


def run(ctx, args) -> int:
    p = build_plan(ctx, args)
    print_plan(ctx, p)
    ctx.emit({"plan": p, "applied": False})
    apply = bool(getattr(args, "apply", False)) and not ctx.dry_run
    if not apply:
        ctx.say("upgrade: plan only (add --apply to execute the local steps)")
        return 0
    if p["refusals"]:
        ctx.say("upgrade: refused (schema compatibility, owner decision D5; migrations need review or cannot be verified):")
        for line in p["refusals"]:
            ctx.say("  - " + line)
        return 2
    if p["needs_review"] and not getattr(args, "reviewed", False):
        ctx.say("upgrade: refused. Migrations need review (%s). After the owner has reviewed them rerun with --reviewed." % ", ".join(p["needs_review"]))
        return 2
    rec = {"sha": p["sha"], "previous": p["current"], "started_at": c.now_iso(), "done": []}
    st_path = c.base() / "state" / "upgrade.json"

    def save(**kw):
        rec.update(kw)
        st_path.parent.mkdir(parents=True, exist_ok=True)
        st_path.write_text(json.dumps(rec, indent=2, sort_keys=True) + "\n")
    switched = False
    try:
        ctx.say("== backup")
        if _step_rc(ctx, ["backup"]) != 0:
            raise RuntimeError("backup failed")
        rec["done"].append("backup")
        ctx.say("== deploy")
        dns = _ns(sha=p["sha"], skip_deps=False, skip_assets=False, restart=False, archive_path=None)
        if deploy.deploy(ctx, dns) != 0:
            raise RuntimeError("deploy failed")
        switched = True
        rec["done"].append("deploy")
        if p["rails_migrations"]:
            ctx.say("== migrations on local Production")
            cmd, env = migrate_cmd(c.base() / "releases" / p["sha"])
            r = c.run(cmd, ctx, env=env, cwd=str(c.base() / "releases" / p["sha"]), capture=False)
            if r.returncode != 0:
                raise RuntimeError("db:migrate failed")
            rec["done"].append("migrate-local")
        if getattr(args, "neon", False) and (p["rails_migrations"] or p["identity_migrations"]):
            ctx.say("== Neon standby migrations (ops/release.sh migrate)")
            r = c.run(["bash", str(c.REPO_ROOT / "ops" / "release.sh"), "migrate", p["sha"]], ctx, capture=False)
            if r.returncode != 0:
                raise RuntimeError("release.sh migrate failed (the Neon standby schema may be behind: neon_sync will refuse to apply, exit 4)")
            rec["done"].append("migrate-neon")
        ctx.say("== schema compatibility")
        rc, res = deploy.schema_cli(["compare", "--expected-sha", p["sha"]], standby=True)
        res = res or {}
        image, standby = res.get("image") or {}, res.get("standby") or {}
        for name, part in (("the local database does not equal this release's migrations", image),
                           ("the local schema and the Neon standby differ", standby)):
            if part and not part.get("ok") and part.get("relation") != "unverifiable":
                raise RuntimeError("%s (%s): %s" % (name, part.get("relation"), "; ".join(part.get("reasons", []))[:300]))
        rec["schema"] = {"image_ok": image.get("ok"), "standby_ok": standby.get("ok"),
                         "standby_relation": standby.get("relation", "unverifiable"), "local_id": (res.get("local") or {}).get("id")}
        if rc != 0:
            ctx.say("   WARNING: schema compatibility is UNVERIFIED (%s); failover promotion stays refused until it is verified"
                    % ("; ".join(sum(((res.get(k) or {}).get("reasons", []) for k in ("image", "standby")), []))[:200] or "check could not run"))
        rec["done"].append("schema-verify")
        ctx.say("== restart + health")
        services.restart(ctx, _ns(services=["rails", "identity", "worker", "scheduler"]))
        if services.health(ctx, _ns()) != 0:
            raise RuntimeError("health check failed")
        rec["done"].append("health")
        save(finished_at=c.now_iso(), result="ok")
        ctx.say("upgrade: done at %s" % p["sha"][:12])
        return 0
    except RuntimeError as e:
        ctx.say("upgrade FAILED: %s" % e)
        if switched:
            ctx.say("== rolling back to %s" % (p["current"] or "?")[:12])
            deploy.rollback(ctx, _ns(restart=True))
        save(finished_at=c.now_iso(), result="failed", error=str(e), rolled_back=switched)
        return 1


def _step_rc(ctx, argv):
    cli = str(c.LOCAL_PROD_DIR / "bin" / "billie-production")
    return c.run([cli] + argv, ctx, capture=False).returncode


class _ns:
    def __init__(self, **kw):
        self.services = None
        self.disable = False
        self.__dict__.update(kw)
