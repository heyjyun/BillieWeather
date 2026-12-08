"""H5: runs each locally available OCR engine over work/h5/docs.json and writes one consolidated file per engine
to results/h5-engines/<engine>.json.gz in the OcrResult shape (engine's original boxes and confidences, untouched).

    .venv/bin/python -I h5/run_engines.py [--engines a,b,...] [--force]

Reuses bench/run.py's launcher (sandbox-exec with networking denied, OMP_NUM_THREADS=4). Engines run one at a time.
"""
import argparse, gzip, json, os, subprocess, sys, tempfile, time
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "bench"))
import run as R  # noqa: E402

# the app's asset table only lists the Tesseract files when OCR and the tesseract engine are switched on
os.environ.setdefault("BILLIE_OCR_ENABLED", "1")
os.environ.setdefault("BILLIE_OCR_ENGINES", "tesseract")

HERE = R.HERE
OUT = os.path.join(HERE, "results", "h5-engines")
LATIN = {"en", "es", "fr", "de"}
# name -> (R.engine_cmd name or custom, language filter)
ENGINES = {
    "vision-app": ("vision-app", None),            # the app's own Apple Vision CLI: accurate level, orientation probing, en-US/zh-Hans/zh-Hant
    "vision-fast": ("vision-fast", None),          # fast level (runners/vision_levels.swift); only languages the fast level supports are used
    "tesseract": ("tesseract", None),              # tesseract.js 7.0.0 via the app adapter, eng+chi_sim+chi_tra
    "rapid-v6small": ("rapid-v6small", None),      # PP-OCRv6 small det+rec (RapidOCR 3.10.0, ORT 1.32.0, Python)
    "rapid-v6tiny": ("rapid-v6tiny", None),
    "rapid-v5mobile": ("rapid-v5mobile", None),    # PP-OCRv5 mobile det + ch rec
    "rapid-v5latin": ("rapid-v5latin", LATIN),     # PP-OCRv5 mobile det + latin rec (documents in en/es/fr/de only)
    "onnx-node-v6small": ("onnx-node-v6small", None),  # same PP-OCRv6 models through runners/onnx.ts on onnxruntime-node 1.31.1 (no Python)
    "onnx-node-v6tiny": ("onnx-node-v6tiny", None),
}


def to_ocr_page(p, idx):
    lines = []
    for l in p.get("lines", []):
        if "box" in l:
            x0, y0, x1, y1 = l["box"]
            line = {"text": l["text"], "confidence": l.get("conf", l.get("confidence")), "x": x0, "y": y0, "width": x1 - x0, "height": y1 - y0, "words": l.get("words", [])}
        else:
            line = dict(l)
            line.setdefault("words", [])
        lines.append(line)
    return {"page": p.get("page") or idx, "width": p.get("width"), "height": p.get("height"), "rotation": p.get("rotation", 0), "lines": lines,
            **({"orientationUncertain": True} if p.get("orientationUncertain") else {})}


def cmd(engine, jobs_path, files):
    if engine == "vision-fast":
        return [os.path.join(HERE, "bin/billie-vision-levels-cli"), "fast", R.VISION_ALL, *files], "files"
    return R.engine_cmd(engine, jobs_path, files)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--engines", default=",".join(ENGINES))
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--limit", type=int, default=0)
    a = ap.parse_args()
    docs = json.load(open(os.path.join(HERE, "work/h5/docs.json")))["documents"]
    os.makedirs(OUT, exist_ok=True)
    for name in a.engines.split(","):
        outp = os.path.join(OUT, f"{name}.json.gz")
        if os.path.exists(outp) and not a.force:
            print("skip", name); continue
        eng, filt = ENGINES[name]
        ids = [k for k, d in sorted(docs.items()) if not filt or d["truth"]["lang"] in filt]
        if a.limit:
            ids = ids[:a.limit]
        jobs = [{"id": k, "files": [docs[k]["file"]]} for k in ids]
        with tempfile.TemporaryDirectory(prefix="h5-") as tmp:
            jp = os.path.join(tmp, "jobs.json")
            json.dump(jobs, open(jp, "w"))
            argv, mode = cmd(eng, jp, [j["files"][0] for j in jobs])
            t0 = time.time()
            r = R.run_process(argv)
            results, prev = {}, 0.0
            if mode == "jobs":
                for t, line in r["lines"]:
                    raw = json.loads(line)
                    pages = [to_ocr_page(p, i + 1) for i, p in enumerate(raw.get("pages") or [])]
                    results[raw["id"]] = {"ms": raw.get("ms", (t - prev) * 1000), "result": {"pages": pages, "errors": raw.get("errors") or [], "unsupported": raw.get("unsupported") or []}}
                    if raw.get("variants"):
                        results[raw["id"]]["result"]["scriptVariants_zh_Hant"] = raw["variants"].get("zh-Hant")
                    prev = t
            else:
                it = iter(r["lines"])
                for j in jobs:
                    t, line = next(it, (prev, '{"errors":[{"code":"missing_output"}],"pages":[]}'))
                    raw = json.loads(line)
                    res = {"pages": [to_ocr_page(p, 1) for p in raw.get("pages") or []], "errors": raw.get("errors") or [], "unsupported": raw.get("unsupported") or []}
                    if raw.get("engine"): res["engine"] = raw["engine"]
                    if raw.get("languagesUsed") is not None: res["languagesUsed"] = raw["languagesUsed"]
                    results[j["id"]] = {"ms": (t - prev) * 1000, "result": res}
                    prev = t
        doc = {"engine": name, "launcher": eng, "documents": len(results), "expected": len(ids), "returncode": r["returncode"], "wall_s": r["wall_s"],
               "peak_rss_mb": r["peak_rss_mb"], "stderr_tail": r["stderr_tail"], "when": time.strftime("%Y-%m-%dT%H:%M:%S"),
               "note": "ms: per-document wall time inside the long-lived engine process (the first document includes model/worker load; Vision ms is arrival time of the output line)",
               "results": results}
        with gzip.open(outp, "wt", encoding="utf-8") as fh:
            json.dump(doc, fh, ensure_ascii=False)
        errs = sum(1 for v in results.values() if v["result"]["errors"])
        print(f"{name}: {len(results)}/{len(ids)} docs, {r['wall_s']:.0f}s, rc={r['returncode']}, docs with errors={errs}", flush=True)
        if r["returncode"] or len(results) != len(ids):
            print(r["stderr_tail"], file=sys.stderr)


if __name__ == "__main__":
    main()
