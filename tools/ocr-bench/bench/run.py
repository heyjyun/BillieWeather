"""Runs one engine configuration over the fixtures and records raw output plus performance.

    .venv/bin/python -I bench/run.py <engine> [--fixtures work/fx] [--tiers clean,...] [--only substr] [--cold 3]

Every engine runs as a separate process under `sandbox-exec` with all networking denied (offline
proof), OMP_NUM_THREADS=4, and its own process tree polled every 50 ms for RSS. Output:
results/raw/<engine>.jsonl (one line per document, normalised lines) and results/raw/<engine>.perf.json.
"""
import argparse
import json
import os
import resource
import subprocess
import sys
import tempfile
import threading
import time

import psutil

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PY = os.path.join(HERE, ".venv", "bin", "python")
NO_NET = ["/usr/bin/sandbox-exec", "-p", "(version 1)(allow default)(deny network*)"]
VISION_APP = "en-US,zh-Hans,zh-Hant"
VISION_ALL = "en-US,zh-Hans,zh-Hant,ja-JP,ko-KR,es-ES,fr-FR,de-DE"


def engine_cmd(engine, jobs_path, files):
    """(argv, mode). mode 'jobs': runner prints one line per document; 'files': one line per file."""
    if engine == "tesseract":
        return ["node", os.path.join(HERE, "build/tesseract-runner.mjs"), jobs_path, "--rotate"], "jobs"
    if engine == "tesseract-norotate":
        return ["node", os.path.join(HERE, "build/tesseract-runner.mjs"), jobs_path], "jobs"
    if engine in ("vision-app", "vision-all"):
        return [os.path.join(HERE, "bin/billie-vision-cli"), VISION_APP if engine == "vision-app" else VISION_ALL, *files], "files"
    if engine.startswith("rapid-"):
        return [PY, "-I", os.path.join(HERE, "runners/rapid.py"), jobs_path, engine[len("rapid-"):]], "jobs"
    if engine.startswith("product-"):
        # product-<backend>[-s<max side>][-t<threads>]: the shipped pipeline from clients/universal
        _, backend, *extra = engine.split("-")
        flags = []
        for x in extra:
            flags += ["--max-side", x[1:]] if x.startswith("s") else ["--threads", x[1:]]
        # OCR_BENCH_PRODUCT_RUNNER: another bundle of the same runner (e.g. a work-in-progress build next to a running bench)
        runner = os.environ.get("OCR_BENCH_PRODUCT_RUNNER", os.path.join(HERE, "onnx/product-runner.mjs"))
        return ["node", runner, jobs_path, "--backend", backend, *flags], "jobs"
    if engine.startswith("onnx-"):
        # onnx-<backend>-<config>[-t<threads>]
        _, backend, config, *extra = engine.split("-")
        flags = ["--threads", extra[0][1:]] if extra else []
        return ["node", os.path.join(HERE, "onnx/onnx-runner.mjs"), jobs_path, "--backend", backend, "--config", config, *flags], "jobs"
    raise SystemExit(f"unknown engine {engine}")


def normalise(engine, raw):
    """Engine output -> {pages:[{page,width,height,lines:[{text,box,conf}]}], errors}."""
    pages = []
    for p in raw.get("pages") or []:
        lines = []
        for l in p.get("lines", []):
            if "box" in l:
                box = l["box"]
            else:
                box = [l["x"], l["y"], l["x"] + l["width"], l["y"] + l["height"]]
            line = {"text": l["text"], "box": [float(v) for v in box], "conf": l.get("confidence", l.get("conf"))}
            if l.get("recovery"):  # product runner: a blurred-decimal recovery and what was read first (Stage F A4)
                line["recovery"] = l["recovery"]
            lines.append(line)
        page = {"page": p.get("page"), "width": p.get("width"), "height": p.get("height"), "rotation": p.get("rotation", 0), "lines": lines}
        if p.get("orientationUncertain"):
            page["orientationUncertain"] = True
        if p.get("flatten"):
            page["flatten"] = p["flatten"]
        pages.append(page)
    out = {"pages": pages, "errors": raw.get("errors") or []}
    variants = raw.get("variants") or {}
    if variants.get("zh-Hant"):  # Tesseract's Traditional reading, offered to the user by the app
        out["variant_zh_Hant"] = normalise(engine, {"pages": variants["zh-Hant"]})["pages"]
    return out


class Monitor(threading.Thread):
    def __init__(self, pid):
        super().__init__(daemon=True)
        self.pid, self.peak, self.stop = pid, 0, False

    def run(self):
        try:
            root = psutil.Process(self.pid)
        except psutil.Error:
            return
        while not self.stop:
            try:
                procs = [root] + root.children(recursive=True)
                rss = sum(p.memory_info().rss for p in procs if p.is_running())
                self.peak = max(self.peak, rss)
            except psutil.Error:
                pass
            time.sleep(0.05)


def run_process(argv, timeout=3600):
    env = dict(os.environ, OMP_NUM_THREADS="4", ORT_NUM_THREADS="4")
    before = resource.getrusage(resource.RUSAGE_CHILDREN)
    t0 = time.perf_counter()
    proc = subprocess.Popen(NO_NET + argv, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env, text=True, bufsize=1)
    mon = Monitor(proc.pid)
    mon.start()
    lines = []
    err = []
    threading.Thread(target=lambda: err.extend(proc.stderr.readlines()), daemon=True).start()
    for line in proc.stdout:
        if line.strip().startswith("{"):
            lines.append((time.perf_counter() - t0, line))
    try:
        proc.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        proc.kill()
    wall = time.perf_counter() - t0
    mon.stop = True
    after = resource.getrusage(resource.RUSAGE_CHILDREN)
    cpu = (after.ru_utime - before.ru_utime) + (after.ru_stime - before.ru_stime)
    return {"lines": lines, "wall_s": wall, "cpu_s": cpu, "peak_rss_mb": mon.peak / 1e6, "returncode": proc.returncode, "stderr_tail": "".join(err[-5:])[-1500:]}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("engine")
    ap.add_argument("--fixtures", default=os.path.join(HERE, "fixtures"))
    ap.add_argument("--tiers", default="clean,multilingual,degraded,complex")
    ap.add_argument("--only", default="")
    ap.add_argument("--langs", default="")
    ap.add_argument("--cold", type=int, default=3, help="extra fresh processes on one receipt for cold-start latency")
    ap.add_argument("--merge", action="store_true", help="re-run the selected documents and replace them in the existing raw file")
    ap.add_argument("--suffix", default="", help="write results/raw/<engine>@<suffix>.* (e.g. a separate latency run)")
    ap.add_argument("--ids", default="", help="comma-separated document ids (exact)")
    a = ap.parse_args()
    truth = json.load(open(os.path.join(a.fixtures, "truth.json")))["documents"]
    tiers = set(a.tiers.split(","))
    langs = set(a.langs.split(",")) if a.langs else None
    ids = set(a.ids.split(",")) if a.ids else None
    docs = [(k, d) for k, d in sorted(truth.items()) if d["tier"] in tiers and (not a.only or a.only in k) and (not langs or d["lang"] in langs) and (not ids or k in ids)]
    name = a.engine + (f"@{a.suffix}" if a.suffix else "")
    load_before = os.getloadavg()
    # a fixed, engine-independent order: clean receipts first so the first (cold) document is comparable
    docs.sort(key=lambda kd: (kd[0] != "en-receipt-retail-1", kd[0]))
    jobs = [{"id": k, "files": [os.path.join(a.fixtures, f) for f in d["files"]]} for k, d in docs]
    outdir = os.path.join(HERE, "results", "raw")
    os.makedirs(outdir, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="ocrbench-") as tmp:
        jobs_path = os.path.join(tmp, "jobs.json")
        json.dump(jobs, open(jobs_path, "w"))
        files = [f for j in jobs for f in j["files"]]
        argv, mode = engine_cmd(a.engine, jobs_path, files)
        r = run_process(argv)
        records = []
        if mode == "jobs":
            prev = 0.0
            for t, line in r["lines"]:
                raw = json.loads(line)
                rec = {"id": raw["id"], "ms": raw.get("ms", (t - prev) * 1000), "arrival_ms": (t - prev) * 1000, **normalise(a.engine, raw)}
                if raw.get("timing"):
                    rec["timing"] = raw["timing"]
                prev = t
                records.append(rec)
        else:  # one line per file, in order
            it = iter(r["lines"])
            prev = 0.0
            for j in jobs:
                pages, errors, ms = [], [], 0.0
                for i, _ in enumerate(j["files"]):
                    t, line = next(it, (prev, '{"errors":[{"code":"missing_output"}]}'))
                    n = normalise(a.engine, json.loads(line))
                    for p in n["pages"]:
                        p["page"] = i + 1
                    pages += n["pages"]
                    errors += n["errors"]
                    ms += (t - prev) * 1000
                    prev = t
                records.append({"id": j["id"], "ms": ms, "arrival_ms": ms, "pages": pages, "errors": errors})
        if a.merge and os.path.exists(os.path.join(outdir, f"{name}.jsonl")):
            # replace only the re-run documents (used after a fixture fix); performance files are left alone
            new = {r["id"]: r for r in records}
            old = [json.loads(l) for l in open(os.path.join(outdir, f"{name}.jsonl")) if l.strip()]
            records = [new.pop(r["id"], r) for r in old] + list(new.values())
            with open(os.path.join(outdir, f"{name}.jsonl"), "w") as fh:
                for rec in records:
                    fh.write(json.dumps(rec, ensure_ascii=False) + "\n")
            print(f"merged {len(jobs)} documents into {name}.jsonl")
            return
        with open(os.path.join(outdir, f"{name}.jsonl"), "w") as fh:
            for rec in records:
                fh.write(json.dumps(rec, ensure_ascii=False) + "\n")
        cold = []
        first = [j for j in jobs if j["id"] == "en-receipt-retail-1"] or jobs[:1]
        for _ in range(a.cold):
            cj = os.path.join(tmp, "cold.json")
            json.dump(first, open(cj, "w"))
            argv, mode = engine_cmd(a.engine, cj, first[0]["files"])
            c = run_process(argv, timeout=600)
            cold.append({"first_result_s": c["lines"][0][0] if c["lines"] else None, "wall_s": c["wall_s"], "peak_rss_mb": c["peak_rss_mb"]})
        perf = {"engine": a.engine, "documents": len(records), "expected": len(jobs), "wall_s": r["wall_s"], "cpu_s": r["cpu_s"],
                "cpu_utilisation": r["cpu_s"] / r["wall_s"] if r["wall_s"] else None, "peak_rss_mb": r["peak_rss_mb"],
                "returncode": r["returncode"], "stderr_tail": r["stderr_tail"], "cold": cold, "network": "denied (sandbox-exec deny network*)",
                "threads": "OMP_NUM_THREADS=4; ORT intra-op 4 where configurable", "when": time.strftime("%Y-%m-%dT%H:%M:%S"),
                "loadavg_before": load_before, "loadavg_after": os.getloadavg()}
        json.dump(perf, open(os.path.join(outdir, f"{name}.perf.json"), "w"), indent=1)
        print(json.dumps({k: perf[k] for k in ("engine", "documents", "expected", "wall_s", "cpu_utilisation", "peak_rss_mb", "returncode")}), "cold:", [round(c["first_result_s"] or -1, 2) for c in cold])
        if r["returncode"]:
            print(r["stderr_tail"], file=sys.stderr)


if __name__ == "__main__":
    main()
