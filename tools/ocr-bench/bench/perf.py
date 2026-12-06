"""Latency and resource benchmark of the shipped PP-OCRv6 Worker (Stage F, Agent C).

    .venv/bin/python -I bench/perf.py [--arm NAME=onnx/perf-runner.mjs ...] [--rounds 2] [--chunk 4] [--suffix x]
    .venv/bin/python -I bench/perf.py --soak 50 [--arm ...]          # one long process per arm: 50 statement pages

Runner: runners/perf.ts (bench/build_runners.sh builds onnx/perf-runner.mjs; OCR_PERF_SRC/OCR_PERF_OUT build
another pipeline version for a second arm). The runner drives the product Worker handler (workerCore.ts) on the
shipped runtime (onnxruntime-web 1.31.1 wasm, ONE thread, no proxy).

Design, so that machine load hits every arm alike:
- The document set (receipts, screenshots, statement pages; clean + multilingual + the complex statement PDFs) is
  cut into chunks of --chunk documents. For every chunk and round, each arm runs the chunk in a FRESH process,
  the arm order rotated chunk by chunk. Arms therefore alternate every ~30 s and see the same load.
- Every process is a cold start: node start -> runtime + three model sessions ("load") -> a fixed probe page
  (en-receipt-retail-1, the "first page") -> the chunk's pages ("warm pages").
- The load average (vm.loadavg) is recorded before and after every process; RSS of the process is sampled
  every 50 ms (psutil) next to the runner's own peak (getrusage) and process.memoryUsage().
- OMP_NUM_THREADS=1; the wasm runtime is single-threaded anyway; processes never overlap.
Output: results/raw/perf@<suffix>.jsonl (every process and page) and a summary printed and written to
results/raw/perf@<suffix>.summary.json.
"""
import argparse
import json
import os
import statistics
import subprocess
import sys
import tempfile
import threading
import time

import psutil

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
NO_NET = ["/usr/bin/sandbox-exec", "-p", "(version 1)(allow default)(deny network*)"]
PROBE = "en-receipt-retail-1"
TYPES = {"receipt": "receipt", "screen": "screenshot", "statement": "statement", "statement_pdf": "statement"}


def loadavg():
    return [float(x) for x in subprocess.run(["sysctl", "-n", "vm.loadavg"], capture_output=True, text=True).stdout.strip("{} \n").split()]


def doc_type(kind):
    if kind.startswith("receipt"):
        return "receipt"
    if kind.startswith("screen"):
        return "screenshot"
    if kind in ("statement", "statement_pdf"):
        return "statement"
    return None


def document_set(fixtures, tiers):
    truth = json.load(open(os.path.join(fixtures, "truth.json")))["documents"]
    docs = []
    for k, d in sorted(truth.items()):
        t = doc_type(d["kind"])
        if t and d["tier"] in tiers and k != PROBE:
            docs.append({"id": k, "type": t, "files": [os.path.join(fixtures, f) for f in d["files"]]})
    # interleave the types so every chunk mixes them (a deterministic order)
    by = {t: [d for d in docs if d["type"] == t] for t in ("receipt", "screenshot", "statement")}
    out = []
    while any(by.values()):
        for t in by:
            if by[t]:
                out.append(by[t].pop(0))
    return out, os.path.join(fixtures, truth[PROBE]["files"][0])


def run_process(arm, jobs, tmp):
    runner, extra = arm
    path = os.path.join(tmp, "jobs.json")
    json.dump(jobs, open(path, "w"))
    env = dict(os.environ, OMP_NUM_THREADS="1", **extra)
    before = loadavg()
    t0 = time.perf_counter()
    proc = subprocess.Popen(NO_NET + ["node", runner, path], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env)
    peak = [0]
    stop = [False]

    def sample():
        try:
            p = psutil.Process(proc.pid)
        except psutil.Error:
            return
        while not stop[0]:
            try:
                peak[0] = max(peak[0], sum(q.memory_info().rss for q in [p] + p.children(recursive=True)))
            except psutil.Error:
                pass
            time.sleep(0.05)

    threading.Thread(target=sample, daemon=True).start()
    lines = []
    for line in proc.stdout:
        if line.startswith("{"):
            rec = json.loads(line)
            rec["arrival_s"] = time.perf_counter() - t0
            lines.append(rec)
    err = proc.stderr.read()
    proc.wait()
    stop[0] = True
    return {"lines": lines, "wall_s": time.perf_counter() - t0, "peak_rss_mb_sampled": round(peak[0] / 1e6, 1), "loadavg_before": before, "loadavg_after": loadavg(),
            "returncode": proc.returncode, "stderr_tail": err[-800:]}


def pct(values, q):
    if not values:
        return None
    s = sorted(values)
    k = (len(s) - 1) * q
    lo, hi = int(k), min(int(k) + 1, len(s) - 1)
    return round(s[lo] + (s[hi] - s[lo]) * (k - lo))


def stats(values):
    return {"n": len(values), "median": pct(values, 0.5), "p95": pct(values, 0.95), "mean": round(statistics.mean(values)) if values else None}


def summarise(records, arms):
    out = {}
    for arm in arms:
        procs = [r for r in records if r["arm"] == arm]
        loads = [p["load"] for p in procs if p.get("load")]
        pages = [pg for p in procs for pg in p["pages"]]
        warm = [pg for pg in pages if pg["index"] > 0 and "timing" in pg]
        first = [pg for pg in pages if pg["index"] == 0 and "timing" in pg]
        s = {
            "processes": len(procs),
            "cold_ready_ms": stats([p["ready_s"] * 1000 for p in procs if p.get("ready_s")]),
            "load_ms": {k: stats([l["ms"][k] for l in loads if k in l["ms"]]) for k in ("det", "cls", "rec", "total")},
            "first_page_ms": stats([pg["ms"] for pg in first]),
            "cold_to_first_result_ms": stats([p["first_result_s"] * 1000 for p in procs if p.get("first_result_s")]),
            "warm_ms": {t: stats([pg["ms"] for pg in warm if pg["type"] == t]) for t in ("receipt", "screenshot", "statement")},
            "warm_stage_median_ms": {t: {k: pct([pg["timing"].get(k, 0) for pg in warm if pg["type"] == t], 0.5) for k in ("prepare", "detect", "boxes", "classify", "recognize", "recover")}
                                     for t in ("receipt", "screenshot", "statement")},
            "decode_ms_median": pct([pg["decode_ms"] for pg in warm], 0.5),
            "cpu_over_wall_warm": round(sum(pg["cpu_ms"] for pg in warm) / max(1, sum(pg["ms"] for pg in warm)), 3),
            "peak_rss_mb_max": max([p["peak_rss_mb_sampled"] for p in procs] or [0]),
            "peak_rss_mb_median": pct([p["peak_rss_mb_sampled"] for p in procs], 0.5),
            "rss_after_load_mb_median": pct([l["mem"]["rss"] for l in loads], 0.5),
            "loadavg_1m": {"min": min(p["loadavg_before"][0] for p in procs), "median": statistics.median(p["loadavg_before"][0] for p in procs),
                           "max": max(max(p["loadavg_before"][0], p["loadavg_after"][0]) for p in procs)} if procs else None,
            "failures": sum(1 for pg in pages if "timing" not in pg) + sum(1 for p in procs if p["returncode"]),
        }
        out[arm] = s
    if len(arms) > 1:
        base = arms[0]
        key = lambda pg: (pg["id"], pg["page"], pg["round"])
        ref = {key(pg): pg["ms"] for r in records if r["arm"] == base for pg in r["pages"] if pg["index"] > 0 and "timing" in pg}
        for arm in arms[1:]:
            ratios = {"receipt": [], "screenshot": [], "statement": []}
            for r in records:
                if r["arm"] != arm:
                    continue
                for pg in r["pages"]:
                    if pg["index"] > 0 and "timing" in pg and key(pg) in ref:
                        ratios[pg["type"]].append(pg["ms"] / ref[key(pg)])
            out[arm]["paired_ratio_vs_" + base] = {t: {"n": len(v), "median": round(statistics.median(v), 3) if v else None, "faster_pages": sum(1 for x in v if x < 1)} for t, v in ratios.items()}
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--arm", action="append", default=[], help="NAME=path/to/perf-runner.mjs[?ENV=VALUE&...] (default shipped=onnx/perf-runner.mjs)")
    ap.add_argument("--fixtures", default=os.path.join(HERE, "fixtures"))
    ap.add_argument("--tiers", default="clean,multilingual,complex")
    ap.add_argument("--types", default="receipt,screenshot,statement")
    ap.add_argument("--rounds", type=int, default=2)
    ap.add_argument("--chunk", type=int, default=4)
    ap.add_argument("--limit", type=int, default=0, help="at most this many documents (smoke runs)")
    ap.add_argument("--soak", type=int, default=0, help="instead: ONE process per arm reading this many statement pages in a row (memory bound, leaks)")
    ap.add_argument("--suffix", default=time.strftime("%Y%m%d-%H%M"))
    a = ap.parse_args()
    arms = {}
    for spec in a.arm or [f"shipped={os.path.join(HERE, 'onnx/perf-runner.mjs')}"]:
        name, path = spec.split("=", 1)
        path, _, query = path.partition("?")  # NAME=runner.mjs?KEY=VALUE&KEY2=VALUE2: environment of that arm only (lab knobs)
        arms[name] = (os.path.abspath(path), dict(kv.split("=", 1) for kv in query.split("&") if kv))
    docs, probe = document_set(a.fixtures, set(a.tiers.split(",")))
    docs = [d for d in docs if d["type"] in a.types.split(",")]
    if a.limit:
        docs = docs[: a.limit]
    machine = {"cpu": subprocess.run(["sysctl", "-n", "machdep.cpu.brand_string"], capture_output=True, text=True).stdout.strip(),
               "ncpu": os.cpu_count(), "mem_gb": round(psutil.virtual_memory().total / 2**30), "node": subprocess.run(["node", "--version"], capture_output=True, text=True).stdout.strip()}
    records = []
    outdir = os.path.join(HERE, "results", "raw")
    os.makedirs(outdir, exist_ok=True)
    raw = open(os.path.join(outdir, f"perf@{a.suffix}.jsonl"), "w")
    with tempfile.TemporaryDirectory(prefix="ocrperf-") as tmp:
        if a.soak:
            stmts = [f for d in docs if d["type"] == "statement" for f in d["files"]]
            files = [stmts[i % len(stmts)] for i in range(a.soak)]
            plan = [(0, i, name, [{"id": "soak", "files": files}], {"soak": "statement"}) for i, name in enumerate(arms)]
        else:
            chunks = [docs[i:i + a.chunk] for i in range(0, len(docs), a.chunk)]
            plan = []
            for rnd in range(a.rounds):
                for c, chunk in enumerate(chunks):
                    names = list(arms)
                    shift = (c + rnd) % len(names)
                    for name in names[shift:] + names[:shift]:
                        jobs = [{"id": PROBE, "files": [probe]}] + [{"id": d["id"], "files": d["files"]} for d in chunk]
                        plan.append((rnd, c, name, jobs, {d["id"]: d["type"] for d in chunk}))
        for n, (rnd, c, name, jobs, types) in enumerate(plan):
            r = run_process(arms[name], jobs, tmp)
            load = next((l for l in r["lines"] if l["type"] == "load"), None)
            pages = []
            for l in r["lines"]:
                if l["type"] == "page":
                    l["type"] = "receipt" if l["id"] == PROBE else types.get(l["id"], types.get("soak", "?"))
                    l["round"] = rnd
                    pages.append(l)
            rec = {"arm": name, "round": rnd, "chunk": c, "load": load, "ready_s": load["arrival_s"] if load else None,
                   "first_result_s": pages[0]["arrival_s"] if pages else None, "pages": pages,
                   **{k: r[k] for k in ("wall_s", "peak_rss_mb_sampled", "loadavg_before", "loadavg_after", "returncode", "stderr_tail")}}
            records.append(rec)
            raw.write(json.dumps(rec) + "\n")
            raw.flush()
            print(f"[{n + 1}/{len(plan)}] {name} r{rnd} c{c}: {len(pages)} pages, {r['wall_s']:.1f} s, peak {r['peak_rss_mb_sampled']} MB, load {r['loadavg_before'][0]:.1f}->{r['loadavg_after'][0]:.1f}"
                  + (f" rc={r['returncode']} {r['stderr_tail'][-200:]}" if r["returncode"] else ""), flush=True)
    raw.close()
    summary = {"suffix": a.suffix, "when": time.strftime("%Y-%m-%dT%H:%M:%S"), "machine": machine, "arms": {k: {"runner": v[0], "env": v[1]} for k, v in arms.items()}, "documents": len(docs), "rounds": a.rounds, "chunk": a.chunk,
               "soak": a.soak, "results": summarise(records, list(arms))}
    if a.soak:
        for name in arms:
            pgs = [pg for r in records if r["arm"] == name for pg in r["pages"]]
            summary["results"][name]["soak_rss_mb"] = [pg["mem"]["rss"] for pg in pgs]
            summary["results"][name]["soak_arraybuffers_mb"] = [pg["mem"]["arrayBuffers"] for pg in pgs]
    json.dump(summary, open(os.path.join(outdir, f"perf@{a.suffix}.summary.json"), "w"), indent=1)
    print(json.dumps(summary["results"], indent=1))


if __name__ == "__main__":
    sys.exit(main())
