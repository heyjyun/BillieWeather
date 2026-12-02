"""Corrupted input, cancellation and offline behaviour per engine.

    .venv/bin/python -I bench/robustness.py [engines...]   -> results/robustness.json

Corrupted input: a zero-byte file, random bytes with a .png name, a PNG truncated to half its size,
then a valid receipt. Records each document's outcome (error code or lines read), whether the
process survived to read the valid file, its exit code and wall time (60 s limit).
Cancellation: starts the engine on a 2-page 300-dpi statement, sends SIGTERM after 1.5 s and measures
how long the process tree takes to disappear (SIGKILL after 10 s).
All runs use sandbox-exec with networking denied, like bench/run.py.
"""
import json
import os
import random
import signal
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from run import HERE, NO_NET, engine_cmd  # noqa: E402

import psutil  # noqa: E402

FX = os.path.join(HERE, "fixtures")


def corrupted(engine, tmp):
    good = os.path.join(FX, "en-receipt-retail-1.png")
    zero = os.path.join(tmp, "zero.png"); open(zero, "wb").close()
    rnd = os.path.join(tmp, "random.png"); open(rnd, "wb").write(random.Random(1).randbytes(50_000))
    data = open(good, "rb").read()
    trunc = os.path.join(tmp, "truncated.png"); open(trunc, "wb").write(data[: len(data) // 2])
    files = [zero, rnd, trunc, good]
    jobs = [{"id": os.path.basename(f), "files": [f]} for f in files]
    jp = os.path.join(tmp, "jobs.json"); json.dump(jobs, open(jp, "w"))
    argv, mode = engine_cmd(engine, jp, files)
    t0 = time.perf_counter()
    try:
        p = subprocess.run(NO_NET + argv, capture_output=True, text=True, timeout=60, env=dict(os.environ, OMP_NUM_THREADS="4"))
        out, code, err = p.stdout, p.returncode, p.stderr
    except subprocess.TimeoutExpired as e:
        out, code, err = (e.stdout or b"").decode() if isinstance(e.stdout, bytes) else (e.stdout or ""), "timeout", ""
    wall = time.perf_counter() - t0
    results = []
    for line in out.splitlines():
        if not line.startswith("{"):
            continue
        d = json.loads(line)
        pages = d.get("pages") or []
        results.append({"errors": [e.get("code") for e in d.get("errors") or []], "lines": sum(len(p.get("lines", [])) for p in pages)})
    names = ["zero-byte", "random-bytes", "truncated-png", "valid-receipt"]
    return {"per_file": dict(zip(names, results)), "outputs": len(results), "exit": code, "wall_s": round(wall, 2), "stderr_tail": err[-300:]}


def cancellation(engine, tmp):
    f1 = os.path.join(FX, "en-statement-pdf-2p.p1.jpg"); f2 = os.path.join(FX, "en-statement-pdf-2p.p2.jpg")
    jobs = [{"id": "pdf", "files": [f1, f2]}]
    jp = os.path.join(tmp, "cjobs.json"); json.dump(jobs, open(jp, "w"))
    argv, _ = engine_cmd(engine, jp, [f1, f2])
    p = subprocess.Popen(NO_NET + argv, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=dict(os.environ, OMP_NUM_THREADS="4"))
    time.sleep(1.5)
    tree = [p.pid] + [c.pid for c in psutil.Process(p.pid).children(recursive=True)] if p.poll() is None else []
    finished_before = p.poll() is not None
    t0 = time.perf_counter()
    p.send_signal(signal.SIGTERM)
    try:
        p.wait(timeout=10)
        killed = False
    except subprocess.TimeoutExpired:
        p.kill(); p.wait(); killed = True
    gone = time.perf_counter() - t0
    alive = [pid for pid in tree if psutil.pid_exists(pid) and psutil.Process(pid).status() != psutil.STATUS_ZOMBIE]
    return {"finished_before_signal": finished_before, "sigterm_to_exit_ms": round(gone * 1000, 1), "needed_sigkill": killed, "orphans": len(alive)}


def main():
    engines = sys.argv[1:] or ["tesseract", "vision-app", "rapid-v6small", "onnx-node-v6small", "onnx-wasm-v6small"]
    out = {}
    with tempfile.TemporaryDirectory(prefix="ocrbench-rob-") as tmp:
        for e in engines:
            out[e] = {"corrupted": corrupted(e, tmp), "cancel": cancellation(e, tmp), "network": "denied for every run (sandbox-exec); results above were produced offline"}
            print(e, json.dumps(out[e]))
    path = os.path.join(HERE, "results", "robustness.json")
    old = json.load(open(path)) if os.path.exists(path) else {}
    old.update(out)
    json.dump(old, open(path, "w"), indent=1)


if __name__ == "__main__":
    main()
