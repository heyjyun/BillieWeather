#!/usr/bin/env python3
"""Read-only census of the agents and scheduled work around this BillieWeather checkout.

Discovers, without contacting or controlling any session:
  * Claude Code sessions on every local account (~/.claude*/sessions/<pid>.json, live PIDs only,
    cwd under BillieWeather). Claim labels follow `claude-<first 8 chars of sessionId>`.
  * Codex sessions (~/.codex/sessions rollout files whose cwd is BillieWeather, touched recently).
  * File claims (.git/billie-coordination/claims.tsv), grouped by owner, flagged when no live
    Claude session matches the label prefix (informational: never releases anything).
  * Scheduled work: BillieWeather launchd agents, and the task register
    (.git/billie-coordination/tasks.tsv) that sessions append to with `register`.
  * main / origin/main and the Development deploy (`ops/dev-update.sh status`).

Usage (run with `python3 -I`):
  ops/agent-census.py                         human-readable snapshot
  ops/agent-census.py events --state FILE     print only what changed since the last call (for a monitor)
  ops/agent-census.py register <label> <start-at|now> <summary...>
                                              add a scheduled or running workstream to the task register
  ops/agent-census.py tasks                   list the task register
See docs/operations/AGENT_SUPERVISION.md.
"""
import fcntl, glob, json, os, plistlib, re, subprocess, sys, time

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HOME = os.path.expanduser("~")
PROJECT_MARK = "BillieWeather"
CODEX_ACTIVE_SECS = 15 * 60


def git(*args):
    try:
        return subprocess.run(["git", "-C", REPO, *args], capture_output=True, text=True, timeout=20).stdout.strip()
    except Exception:
        return ""


# os.path.join keeps an absolute --git-common-dir as is and anchors a relative one at REPO.
COORD = os.path.join(REPO, git("rev-parse", "--git-common-dir") or ".git", "billie-coordination")
TASKS = os.path.join(COORD, "tasks.tsv")


def alive(pid):
    try:
        os.kill(int(pid), 0)
        return True
    except Exception:
        return False


LIMIT_RE = re.compile(r"hit your [\w. -]*limit[^\"]*|usage limit[^\"]*", re.I)


def limit_state(cfg, sid):
    """Return the usage-limit message if the session's transcript currently ends in one, else None."""
    for tr in glob.glob(os.path.join(cfg, "projects", "*", sid + ".jsonl")):
        try:
            with open(tr, "rb") as fh:
                fh.seek(max(0, os.path.getsize(tr) - 65536))
                tail = fh.read().decode("utf-8", "ignore").splitlines()[-4:]
        except Exception:
            continue
        for line in reversed(tail):
            if '"isApiErrorMessage":true' in line:
                m = LIMIT_RE.search(line)
                return m.group(0)[:80] if m else "api error"
            if '"type":"assistant"' in line or '"type":"user"' in line:
                return None
    return None


def claude_sessions():
    out = []
    for cfg in sorted(glob.glob(os.path.join(HOME, ".claude*"))):
        if not os.path.isdir(cfg):
            continue
        for f in glob.glob(os.path.join(cfg, "sessions", "*.json")):
            try:
                d = json.load(open(f))
            except Exception:
                continue
            if not alive(d.get("pid", 0)) or PROJECT_MARK not in d.get("cwd", ""):
                continue
            sid = d.get("sessionId", "")
            out.append({"account": os.path.basename(cfg), "name": d.get("name", "?"),
                        "label": "claude-" + sid[:8], "sid": sid, "status": d.get("status", "?"),
                        "pid": d.get("pid"), "started": int(d.get("startedAt", 0) / 1000),
                        "limit": limit_state(cfg, sid)})
    return sorted(out, key=lambda s: s["started"])


def codex_sessions():
    out, now = [], time.time()
    for p in glob.glob(os.path.join(HOME, ".codex", "sessions", "*", "*", "*", "*.jsonl")):
        mt = os.path.getmtime(p)
        if now - mt > 36 * 3600:
            continue
        cwd = None
        try:
            with open(p, errors="ignore") as fh:
                for line in fh:
                    try:
                        pl = json.loads(line).get("payload", {})
                    except Exception:
                        continue
                    if isinstance(pl, dict) and pl.get("cwd"):
                        cwd = pl["cwd"]
                        break
        except Exception:
            continue
        if cwd and PROJECT_MARK in cwd and "Engineering" not in cwd:
            rid = os.path.basename(p)[:-6].split("-")[-5:]
            out.append({"id": "codex-" + "-".join(rid)[:13], "mtime": int(mt), "active": now - mt < CODEX_ACTIVE_SECS})
    return sorted(out, key=lambda s: s["mtime"])


def claims(live_labels):
    owners = {}
    try:
        for line in open(os.path.join(COORD, "claims.tsv")):
            parts = line.rstrip("\n").split("\t")
            if len(parts) >= 3:
                o = owners.setdefault(parts[1], {"n": 0, "newest": ""})
                o["n"] += 1
                o["newest"] = max(o["newest"], parts[2])
    except FileNotFoundError:
        pass
    for owner, o in owners.items():
        m = re.match(r"claude-([0-9a-f]{8})", owner)
        o["live"] = ("yes" if m and ("claude-" + m.group(1)) in live_labels else "no" if m else "unknown")
    return owners


def launchd_jobs():
    loaded = subprocess.run(["launchctl", "list"], capture_output=True, text=True).stdout
    out = []
    for f in sorted(glob.glob(os.path.join(HOME, "Library", "LaunchAgents", "*billie*.plist"))):
        try:
            d = plistlib.load(open(f, "rb"))
        except Exception:
            continue
        label = d.get("Label", os.path.basename(f))
        cal = d.get("StartCalendarInterval")
        when = ""
        if isinstance(cal, dict):
            when = "cal %s-%s %02d:%02d" % (cal.get("Month", "*"), cal.get("Day", "*"), cal.get("Hour", 0), cal.get("Minute", 0))
        if d.get("StartInterval"):
            when += (" " if when else "") + "every %ss" % d["StartInterval"]
        out.append({"label": label, "when": when or "on-demand", "loaded": label in loaded})
    return out


def tasks():
    rows = []
    try:
        for line in open(TASKS):
            if line.strip() and not line.startswith("#"):
                rows.append(line.rstrip("\n").split("\t"))
    except FileNotFoundError:
        pass
    return rows


def dev_status():
    try:
        s = subprocess.run([os.path.join(REPO, "ops", "dev-update.sh"), "status"], capture_output=True,
                           text=True, timeout=60).stdout
    except Exception as e:
        return {"error": str(e)}
    d = {}
    for key in ("committed main", "deployed", "Dev.app", "last failure", "Web :3000"):
        m = re.search(r"^%s:\s+(.*)$" % re.escape(key), s, re.M)
        d[key] = m.group(1).strip() if m else "?"
    return d


def collect():
    cs = claude_sessions()
    return {"claude": cs, "codex": codex_sessions(), "claims": claims({s["label"] for s in cs}),
            "launchd": launchd_jobs(), "tasks": tasks(), "dev": dev_status(),
            "head": git("log", "-1", "--format=%h %s"), "origin": git("rev-parse", "--short", "origin/main")}


def fmt_t(ts):
    return time.strftime("%m-%d %H:%M", time.localtime(ts))


def snapshot():
    c = collect()
    print("BillieWeather agent census", time.strftime("%Y-%m-%d %H:%M %Z"))
    print("main:", c["head"], "| origin/main:", c["origin"])
    print("dev :", "  ".join("%s=%s" % kv for kv in c["dev"].items()))
    print("\nClaude sessions (live):")
    for s in c["claude"]:
        print("  %-16s %-20s %-17s %-7s started %s%s" % (s["account"], s["name"], s["label"], s["status"], fmt_t(s["started"]),
                                                     ("  LIMITED: " + s["limit"]) if s["limit"] else ""))
    print("\nCodex sessions (BillieWeather, last 36h):")
    for s in c["codex"]:
        print("  %-16s last write %s %s" % (s["id"], fmt_t(s["mtime"]), "ACTIVE" if s["active"] else "quiet"))
    print("\nClaims by owner (live = a live Claude session matches the label):")
    for o, v in sorted(c["claims"].items()):
        print("  %-34s %3d paths  newest %s  live=%s" % (o, v["n"], v["newest"], v["live"]))
    print("\nlaunchd agents:")
    for j in c["launchd"]:
        print("  %-48s %-26s %s" % (j["label"], j["when"], "loaded" if j["loaded"] else "NOT loaded"))
    print("\nTask register (%s):" % TASKS)
    for r in c["tasks"]:
        print("  " + " | ".join(r))


def keys(c):
    k = {}
    for s in c["claude"]:
        k["session " + s["label"]] = "%s %s (%s)" % (s["name"], s["account"], s["label"])
        if s["limit"]:
            k["limited " + s["label"]] = "%s: %s" % (s["name"], s["limit"])
    for s in c["codex"]:
        k["codex-active " + s["id"]] = "active" if s["active"] else None
    for o, v in c["claims"].items():
        k["claims " + o] = "%d paths" % v["n"]
    for j in c["launchd"]:
        k["launchd " + j["label"]] = j["when"] + (" loaded" if j["loaded"] else " not-loaded")
    for r in c["tasks"]:
        k["task " + "|".join(r[:3])] = " | ".join(r)
    k["main"] = c["head"]
    k["origin/main"] = c["origin"]
    k["dev deployed"] = c["dev"].get("deployed")
    k["dev last failure"] = c["dev"].get("last failure")
    return {a: b for a, b in k.items() if b is not None}


def events(state_path):
    now = keys(collect())
    try:
        prev = json.load(open(state_path))
    except Exception:
        prev = None
    json.dump(now, open(state_path, "w"))
    if prev is None:
        print("census baseline: %d items" % len(now))
        return
    stamp = time.strftime("%H:%M")
    for k in sorted(set(now) | set(prev)):
        if k not in prev:
            print("%s NEW %s: %s" % (stamp, k, now[k]))
        elif k not in now:
            print("%s GONE %s (was %s)" % (stamp, k, prev[k]))
        elif now[k] != prev[k]:
            print("%s CHANGED %s: %s -> %s" % (stamp, k, prev[k], now[k]))
    sys.stdout.flush()


def register(label, start_at, summary):
    os.makedirs(COORD, exist_ok=True)
    clean = lambda s: s.replace("\t", " ").replace("\n", " ").strip()
    row = "\t".join([time.strftime("%Y-%m-%d %H:%M:%S"), clean(label), clean(start_at), "registered", clean(summary)])
    with open(TASKS, "a") as fh:
        fcntl.flock(fh, fcntl.LOCK_EX)
        if fh.tell() == 0:
            fh.write("# registered_at\tlabel\tstart_at\tstatus\tsummary (append-only; see docs/operations/AGENT_SUPERVISION.md)\n")
        fh.write(row + "\n")
    print("registered:", row)


def main(argv):
    if not argv:
        return snapshot()
    if argv[0] == "events" and len(argv) == 3 and argv[1] == "--state":
        return events(argv[2])
    if argv[0] == "register" and len(argv) >= 4:
        return register(argv[1], argv[2], " ".join(argv[3:]))
    if argv[0] == "tasks":
        for r in tasks():
            print(" | ".join(r))
        return
    print(__doc__)
    sys.exit(2)


if __name__ == "__main__":
    main(sys.argv[1:])
