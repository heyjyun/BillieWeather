#!/usr/bin/env python3
"""Verified execution status and heartbeat for one campaign (no AI model involved).

State lives outside Git and outside ~/Documents (macOS blocks launchd jobs from reading it), in
~/.billieweather-dev/campaigns/<label>/ (state.json, events.log, heartbeat, runs/<key>/{log,exit,pid,cmd}).
It survives context compaction, session restarts and usage-limit resets. Nothing here is committed.
install-agent copies this script to that directory's bin/ and has launchd run the copy, the same
pattern as ops/dev-update.sh. A launchd tick cannot start commands whose working directory is under
~/Documents; such restarts happen on the next `tick` run from a terminal. Re-run install-agent after changing this script.

Every `status` call re-verifies each entry: process liveness (kill -0 plus the recorded start time,
so a reused PID is not mistaken for the task), child processes, log growth against a per-task
stall threshold, exit codes written by the run wrapper, agent transcript activity, and peer
process liveness. A task is never shown RUNNING only because it was launched.

States: RUNNING, WAITING_FOR_PEER, WAITING_FOR_USAGE_RESET, BLOCKED, IDLE, FAILED, COMPLETED.

  python3 -I ops/campaign-status.py [--label L] status [--json]      verified status (default)
  ... run KEY --task T --stall-min N [--resume] [--lock-pattern RE] -- CMD...
                                      start CMD detached; refuses duplicates (same KEY running, or a
                                      live process matching --lock-pattern, e.g. another campaign's
                                      regression of the same sha); --resume lets `tick` restart it
  ... track-process KEY --pid P --task T [--log F] [--stall-min N]  watch an existing process
  ... track-agent KEY --output F --task T [--stall-min N]          watch a subagent transcript file
  ... wait-peer KEY --task T [--peer NAME] [--pid P] [--log F]      waiting on another session
  ... wait-reset KEY --until "YYYY-MM-DD HH:MM" --task T            waiting on a usage-limit reset
  ... block KEY --reason R | done KEY [--failed] [--note N] | forget KEY
  ... tick                            verify everything, append a heartbeat, restart dead --resume runs
  ... install-agent [--every SEC] | uninstall-agent    launchd job running `tick` (default 300 s)
"""
import argparse, datetime as dt, json, os, re, shlex, signal, subprocess, sys, time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
STATES = ("RUNNING", "WAITING_FOR_PEER", "WAITING_FOR_USAGE_RESET", "BLOCKED", "IDLE", "FAILED", "COMPLETED")


def home(label):
    d = Path(os.environ.get("BILLIE_CAMPAIGN_STATE", str(Path.home() / ".billieweather-dev" / "campaigns"))) / label
    (d / "runs").mkdir(parents=True, exist_ok=True)
    return d


def now():
    return dt.datetime.now().astimezone()


def iso(t=None):
    return (t or now()).isoformat(timespec="seconds")


def load(d):
    p = d / "state.json"
    return json.loads(p.read_text()) if p.exists() else {"entries": {}}


def save(d, state):
    tmp = d / "state.json.tmp"
    tmp.write_text(json.dumps(state, indent=2, sort_keys=True))
    tmp.replace(d / "state.json")


def event(d, text):
    with open(d / "events.log", "a") as f:
        f.write(f"{iso()} {text}\n")


def pid_start(pid):
    r = subprocess.run(["ps", "-o", "lstart=", "-p", str(pid)], capture_output=True, text=True)
    return r.stdout.strip() or None


def alive(pid, start):
    try:
        os.kill(int(pid), 0)
    except (ProcessLookupError, ValueError, TypeError):
        return False
    except PermissionError:
        pass
    return start is None or pid_start(pid) == start


def children(pid):
    out, todo = [], [str(pid)]
    while todo:
        p = todo.pop()
        r = subprocess.run(["pgrep", "-P", p], capture_output=True, text=True)
        for c in r.stdout.split():
            cmd = subprocess.run(["ps", "-o", "command=", "-p", c], capture_output=True, text=True).stdout.strip()
            out.append((int(c), cmd[:90]))
            todo.append(c)
    return out


def file_age_min(path):
    """Minutes since the last write; for a directory, since the newest file in it was written."""
    try:
        if path and os.path.isdir(path):
            stamps = [os.path.getmtime(os.path.join(r, f)) for r, _, fs in os.walk(path) for f in fs]
            return (time.time() - max(stamps or [os.path.getmtime(path)])) / 60.0
        return (time.time() - os.path.getmtime(path)) / 60.0
    except (OSError, TypeError):
        return None


def matching_processes(pattern, exclude=()):
    r = subprocess.run(["ps", "-eo", "pid=,command="], capture_output=True, text=True)
    hits = []
    for line in r.stdout.splitlines():
        pid, _, cmd = line.strip().partition(" ")
        if pid.isdigit() and int(pid) not in exclude and int(pid) != os.getpid() and re.search(pattern, cmd) and "campaign-status.py" not in cmd:
            hits.append((int(pid), cmd[:120]))
    return hits


def verify(e, d):
    """Return (state, detail dict) from observation only."""
    kind, info = e["kind"], {}
    if e.get("manual") in ("COMPLETED", "FAILED", "BLOCKED"):
        return e["manual"], {"note": e.get("note", "")}
    if kind in ("run", "process"):
        run = d / "runs" / e["key"]
        exitf = run / "exit"
        live = alive(e.get("pid"), e.get("pid_start"))
        info["pid"] = e.get("pid")
        log = e.get("log")
        age = file_age_min(log)
        info["log"] = log
        info["log_idle_min"] = None if age is None else round(age, 1)
        if live:
            info["children"] = children(e["pid"])
            if age is not None and age > e.get("stall_min", 30):
                return "BLOCKED", {**info, "note": f"stalled: no log growth for {age:.0f} min (threshold {e.get('stall_min', 30)})"}
            return "RUNNING", info
        if exitf.exists():
            code = exitf.read_text().strip()
            info["exit"] = code
            return ("COMPLETED" if code == "0" else "FAILED"), info
        if kind == "run":
            return "FAILED", {**info, "note": "process ended without writing an exit code (killed or crashed)"}
        return "IDLE", {**info, "note": "process ended; exit status not observable (not started by this tool): check the log"}
    if kind == "agent":
        age = file_age_min(e.get("output"))
        info["transcript_idle_min"] = None if age is None else round(age, 1)
        if age is None:
            return "FAILED", {**info, "note": "transcript file missing"}
        if age <= e.get("stall_min", 20):
            return "RUNNING", info
        return "IDLE", {**info, "note": f"no transcript activity for {age:.0f} min: finished, waiting, or stalled; mark it with done/block"}
    if kind == "peer":
        if e.get("pid"):
            live = alive(e["pid"], e.get("pid_start"))
            age = file_age_min(e.get("log"))
            info.update(pid=e["pid"], peer_alive=live, log=e.get("log"), log_idle_min=None if age is None else round(age, 1))
            if not live:
                return "IDLE", {**info, "note": "peer process has ended: collect its result (" + (e.get("log") or "no log") + ")"}
            if age is not None and age > e.get("stall_min", 45):
                return "BLOCKED", {**info, "note": f"peer process alive but its log is idle for {age:.0f} min"}
        return "WAITING_FOR_PEER", {**info, "peer": e.get("peer", "")}
    if kind == "reset":
        until = dt.datetime.fromisoformat(e["until"])
        if now() < until:
            return "WAITING_FOR_USAGE_RESET", {"until": e["until"]}
        return "IDLE", {"note": f"usage reset time {e['until']} has passed: resume the task"}
    return "IDLE", {}


def launch(d, e):
    run = d / "runs" / e["key"]
    run.mkdir(parents=True, exist_ok=True)
    for f in ("exit",):
        (run / f).unlink(missing_ok=True)
    log = run / "log"
    wrapped = f"{e['cmd']} >> {shlex.quote(str(log))} 2>&1; echo $? > {shlex.quote(str(run / 'exit'))}"
    p = subprocess.Popen(["/bin/bash", "-c", wrapped], cwd=e.get("cwd", str(ROOT)), stdin=subprocess.DEVNULL,
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
    time.sleep(0.2)
    e.update(pid=p.pid, pid_start=pid_start(p.pid), log=str(log), started=iso(), manual=None)
    (run / "pid").write_text(str(p.pid))
    (run / "cmd").write_text(e["cmd"])


def show(d, state, as_json):
    rows = []
    for key, e in sorted(state["entries"].items(), key=lambda kv: kv[1].get("started", "")):
        st, info = verify(e, d)
        rows.append({"key": key, "state": st, "task": e.get("task", ""), "kind": e["kind"], "started": e.get("started"), **info})
    if as_json:
        print(json.dumps({"label": d.name, "checked": iso(), "entries": rows}, indent=2, default=str))
        return rows
    print(f"campaign {d.name}   verified {iso()}   state dir {d}")
    if not rows:
        print("  (no tracked work)")
    for r in rows:
        print(f"\n  [{r['state']}] {r['key']}  ({r['kind']}, started {r.get('started') or '-'})")
        print(f"    task: {r['task']}")
        for k in ("pid", "peer", "peer_alive", "log", "log_idle_min", "transcript_idle_min", "exit", "until", "note"):
            if r.get(k) not in (None, ""):
                print(f"    {k}: {r[k]}")
        for c in (r.get("children") or [])[:8]:
            print(f"    child {c[0]}: {c[1]}")
    hb = d / "heartbeat"
    if hb.exists():
        print(f"\n  last tick: {hb.read_text().strip()}")
    return rows


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--label", default=os.environ.get("BILLIE_CAMPAIGN", "claude-852f5f73"))
    sub = ap.add_subparsers(dest="cmd")
    s = sub.add_parser("status"); s.add_argument("--json", action="store_true")
    r = sub.add_parser("run"); r.add_argument("key"); r.add_argument("--task", required=True); r.add_argument("--stall-min", type=int, default=30)
    r.add_argument("--resume", action="store_true"); r.add_argument("--lock-pattern")
    tp = sub.add_parser("track-process"); tp.add_argument("key"); tp.add_argument("--pid", type=int, required=True); tp.add_argument("--task", required=True)
    tp.add_argument("--log"); tp.add_argument("--stall-min", type=int, default=30)
    ta = sub.add_parser("track-agent"); ta.add_argument("key"); ta.add_argument("--output", required=True); ta.add_argument("--task", required=True); ta.add_argument("--stall-min", type=int, default=20)
    wp = sub.add_parser("wait-peer"); wp.add_argument("key"); wp.add_argument("--task", required=True); wp.add_argument("--peer", default="")
    wp.add_argument("--pid", type=int); wp.add_argument("--log"); wp.add_argument("--stall-min", type=int, default=45)
    wr = sub.add_parser("wait-reset"); wr.add_argument("key"); wr.add_argument("--until", required=True); wr.add_argument("--task", required=True)
    b = sub.add_parser("block"); b.add_argument("key"); b.add_argument("--reason", required=True)
    dn = sub.add_parser("done"); dn.add_argument("key"); dn.add_argument("--failed", action="store_true"); dn.add_argument("--note", default="")
    fg = sub.add_parser("forget"); fg.add_argument("key")
    sub.add_parser("tick")
    ia = sub.add_parser("install-agent"); ia.add_argument("--every", type=int, default=300)
    sub.add_parser("uninstall-agent")
    raw = sys.argv[1:]
    run_argv = raw[raw.index("--") + 1:] if "--" in raw else []
    a = ap.parse_args(raw[:raw.index("--")] if "--" in raw else raw)
    d = home(a.label)
    state = load(d)
    E = state["entries"]
    cmd = a.cmd or "status"

    if cmd == "status":
        show(d, state, getattr(a, "json", False)); return
    if cmd == "run":
        argv = run_argv
        if not argv:
            sys.exit("run: missing command after --")
        if a.key in E and verify(E[a.key], d)[0] == "RUNNING":
            sys.exit(f"refused: {a.key} is already RUNNING (pid {E[a.key].get('pid')})")
        if a.lock_pattern:
            hits = matching_processes(a.lock_pattern)
            if hits:
                E[a.key] = {"key": a.key, "kind": "peer", "task": a.task + " (duplicate refused)", "pid": hits[0][0], "pid_start": pid_start(hits[0][0]), "started": iso()}
                save(d, state); event(d, f"{a.key} refused duplicate; matching process {hits[0]}")
                sys.exit(f"refused: matching process already running: {hits[0]}  (recorded as WAITING_FOR_PEER)")
        e = {"cwd": os.getcwd(), "key": a.key, "kind": "run", "task": a.task, "stall_min": a.stall_min, "resume": a.resume, "cmd": shlex.join(argv), "lock_pattern": a.lock_pattern, "restarts": 0}
        launch(d, e); E[a.key] = e; save(d, state); event(d, f"{a.key} started pid {e['pid']}: {e['cmd']}")
        print(f"started {a.key} pid {e['pid']} log {e['log']}"); return
    if cmd == "track-process":
        E[a.key] = {"key": a.key, "kind": "process", "task": a.task, "pid": a.pid, "pid_start": pid_start(a.pid), "log": a.log, "stall_min": a.stall_min, "started": iso()}
    elif cmd == "track-agent":
        E[a.key] = {"key": a.key, "kind": "agent", "task": a.task, "output": a.output, "stall_min": a.stall_min, "started": iso()}
    elif cmd == "wait-peer":
        E[a.key] = {"key": a.key, "kind": "peer", "task": a.task, "peer": a.peer, "pid": a.pid, "pid_start": pid_start(a.pid) if a.pid else None, "log": a.log, "stall_min": a.stall_min, "started": iso()}
    elif cmd == "wait-reset":
        until = dt.datetime.fromisoformat(a.until)
        if until.tzinfo is None:
            until = until.astimezone()
        E[a.key] = {"key": a.key, "kind": "reset", "task": a.task, "until": until.isoformat(timespec="minutes"), "started": iso()}
    elif cmd in ("block", "done"):
        if a.key not in E:
            sys.exit(f"unknown key {a.key}")
        E[a.key]["manual"] = "BLOCKED" if cmd == "block" else ("FAILED" if a.failed else "COMPLETED")
        E[a.key]["note"] = getattr(a, "reason", None) or getattr(a, "note", "")
        E[a.key]["ended"] = iso()
    elif cmd == "forget":
        E.pop(a.key, None)
    elif cmd == "tick":
        lines = []
        for key, e in E.items():
            st, info = verify(e, d)
            if e["kind"] == "run" and st == "FAILED" and e.get("resume") and e.get("restarts", 0) < 3 and not (d / "runs" / key / "exit").exists():
                if e.get("lock_pattern") and matching_processes(e["lock_pattern"]):
                    lines.append(f"{key}=FAILED(not restarted: matching process exists)")
                    continue
                e["restarts"] = e.get("restarts", 0) + 1
                launch(d, e); event(d, f"{key} restarted (#{e['restarts']}) pid {e['pid']}")
                st, info = "RUNNING", {}
            if e.get("last_state") != st:
                event(d, f"{key} {e.get('last_state')} -> {st} {info.get('note', '')}".rstrip())
                e["last_state"] = st
            lines.append(f"{key}={st}")
        (d / "heartbeat").write_text(f"{iso()} " + " ".join(lines) + "\n")
    elif cmd == "install-agent":
        plist = Path.home() / "Library/LaunchAgents" / f"com.billieweather.campaign-status.{a.label}.plist"
        py = "/usr/bin/python3"
        (d / "bin").mkdir(exist_ok=True)
        copy = d / "bin" / "campaign-status.py"
        copy.write_text(Path(__file__).read_text())
        plist.write_text(f"""<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>com.billieweather.campaign-status.{a.label}</string>
<key>ProgramArguments</key><array><string>{py}</string><string>-I</string><string>{copy}</string><string>--label</string><string>{a.label}</string><string>tick</string></array>
<key>StartInterval</key><integer>{a.every}</integer>
<key>RunAtLoad</key><true/>
<key>StandardErrorPath</key><string>{d / 'tick.err'}</string>
</dict></plist>
""")
        subprocess.run(["launchctl", "unload", str(plist)], capture_output=True)
        subprocess.run(["launchctl", "load", str(plist)], check=True)
        print(f"installed {plist} (tick every {a.every} s)")
        return
    elif cmd == "uninstall-agent":
        plist = Path.home() / "Library/LaunchAgents" / f"com.billieweather.campaign-status.{a.label}.plist"
        subprocess.run(["launchctl", "unload", str(plist)], capture_output=True)
        plist.unlink(missing_ok=True)
        print("uninstalled"); return
    save(d, state)
    if cmd not in ("tick",):
        event(d, f"{cmd} {getattr(a, 'key', '')}")
        show(d, state, False)


if __name__ == "__main__":
    main()
