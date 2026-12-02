"""Configuration sweeps with the Python reference (RapidOCR + ONNX Runtime), answering the open
questions of docs/research/ocr/CANDIDATE_SHORTLIST.md that need a measurement:
detection input size, threads, memory arena, INT8 quantisation, CoreML execution provider, word boxes.

    .venv/bin/python -I bench/sweeps.py [names...]   -> results/sweeps.json

Subset: every clean document, the multilingual statements and the 300-dpi PDF pages (32 documents).
Each configuration runs in this process one after another; latency is per document after a warm-up."""
import json, os, statistics, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import metrics as M
HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MD = os.path.join(HERE, "models")
truth = json.load(open(os.path.join(HERE, "fixtures", "truth.json")))["documents"]
DOCS = [k for k, d in sorted(truth.items()) if d["tier"] == "clean" or (d["tier"] == "multilingual" and d["kind"] == "statement" and d["lang"] != "ko") or d["kind"] in ("statement_pdf", "mixed_pdf")]

def quantised(name):
    """Dynamic INT8 (weights) of a model, cached in models/int8/."""
    from onnxruntime.quantization import QuantType, quantize_dynamic
    out = os.path.join(MD, "int8", name); os.makedirs(os.path.dirname(out), exist_ok=True)
    if not os.path.exists(out):
        quantize_dynamic(os.path.join(MD, name), out, weight_type=QuantType.QUInt8)
    return out

def build(cfg):
    from rapidocr import RapidOCR
    from rapidocr.utils.typings import ModelType, OCRVersion
    det, rec = cfg.get("det", "PP-OCRv6_det_small.onnx"), cfg.get("rec", "PP-OCRv6_rec_small.onnx")
    p = {"Global.log_level": "error", "Det.model_path": quantised(det) if cfg.get("int8_det") else os.path.join(MD, det),
         "Rec.model_path": quantised(rec) if cfg.get("int8_rec") else os.path.join(MD, rec),
         "Cls.model_path": os.path.join(MD, "ch_ppocr_mobile_v2.0_cls_mobile.onnx"),
         "Det.ocr_version": OCRVersion.PPOCRV6, "Rec.ocr_version": OCRVersion.PPOCRV6, "Det.model_type": ModelType.SMALL, "Rec.model_type": ModelType.SMALL,
         "EngineConfig.onnxruntime.intra_op_num_threads": cfg.get("threads", 4), "EngineConfig.onnxruntime.inter_op_num_threads": 1}
    for k, v in cfg.get("params", {}).items(): p[k] = v
    return RapidOCR(params=p)

CONFIGS = {
    "default (min side 736, max side 2000, 4 threads, arena off)": {},
    "threads 2": {"threads": 2},
    "threads 1": {"threads": 1},
    "arena on": {"params": {"EngineConfig.onnxruntime.enable_cpu_mem_arena": True}},
    "det limit max 960": {"params": {"Det.limit_type": "max", "Det.limit_side_len": 960}},
    "det limit max 1536": {"params": {"Det.limit_type": "max", "Det.limit_side_len": 1536}},
    "max side 4000 (no page downscale)": {"params": {"Global.max_side_len": 4000}},
    "no 0/180 classifier": {"params": {"Global.use_cls": False}},
    "INT8 dynamic rec": {"int8_rec": True},
    "INT8 dynamic det+rec": {"int8_rec": True, "int8_det": True},
    "CoreML execution provider": {"params": {"EngineConfig.onnxruntime.use_coreml": True}},
    "word boxes on": {"params": {"Global.return_word_box": True}},
}

def run(name, cfg):
    import psutil, resource
    t0 = time.perf_counter()
    try:
        eng = build(cfg)
    except Exception as e:
        return {"error": f"{type(e).__name__}: {str(e)[:200]}"}
    load_s = time.perf_counter() - t0
    tot = exact = edit = chars = rows_ok = rows_n = 0; ms = []; words = 0; fields = []
    eng(os.path.join(HERE, "fixtures", "en-receipt-retail-1.png"))  # warm-up
    for k in DOCS:
        d = truth[k]; pages = []; t1 = time.perf_counter()
        try:
            for f in d["files"]:
                o = eng(os.path.join(HERE, "fixtures", f)); lines = []
                if o.boxes is not None:
                    for b, t, s in zip(o.boxes, o.txts, o.scores):
                        xs, ys = [float(q[0]) for q in b], [float(q[1]) for q in b]
                        lines.append({"text": t, "box": [min(xs), min(ys), max(xs), max(ys)], "conf": float(s)})
                    if cfg.get("params", {}).get("Global.return_word_box") and o.word_results: words += sum(len(w) for w in o.word_results)
                pages.append({"lines": lines})
        except Exception as e:
            return {"error": f"{k}: {type(e).__name__}: {str(e)[:200]}"}
        ms.append((time.perf_counter() - t1) * 1000 / len(d["files"]))
        text = M.reading_text(pages); a = M.amounts(d["amounts"], text, d["lang"])
        tot += a["total"]; exact += a["exact"]
        tn = M.norm(d["text"]); edit += M.Levenshtein.distance(tn, M.norm(text)); chars += len(tn)
        fs = M.field_scores(d["fields"], M.extract_fields(pages, d["lang"])); fields += [fs[x] for x in ("date", "currency", "total") if x in fs]
        if d["rows"]:
            ok, n, _ = M.statement_rows(pages, d["lang"], d["rows"], d.get("negative_style") == "columns"); rows_ok += ok; rows_n += n
    ms.sort()
    return {"docs": len(DOCS), "load_s": round(load_s, 2), "cer_pct": round(100 * edit / chars, 2), "amount_exact_pct": round(100 * exact / tot, 2), "amounts": tot,
            "critical_fields_pct": round(100 * sum(fields) / len(fields), 1), "rows_exact_pct": round(100 * rows_ok / max(1, rows_n), 1),
            "page_ms_median": round(statistics.median(ms)), "page_ms_p95": round(ms[int(0.95 * (len(ms) - 1))]), "page_ms_max": round(ms[-1]),
            "rss_mb_after": round(psutil.Process().memory_info().rss / 1e6), "word_boxes": words or None, "loadavg_1m": round(os.getloadavg()[0], 1)}

if __name__ == "__main__":
    path = os.path.join(HERE, "results", "sweeps.json")
    out = json.load(open(path)) if os.path.exists(path) else {}
    for name in (sys.argv[1:] or CONFIGS):
        # one fresh process per configuration so RSS and model caches do not leak between them
        if os.environ.get("SWEEP_CHILD") != name and len(sys.argv) != 2:
            import subprocess
            subprocess.run([sys.executable, "-I", __file__, name], env=dict(os.environ, SWEEP_CHILD=name, OMP_NUM_THREADS="4")); continue
        r = run(name, CONFIGS[name]); print(name, json.dumps(r), flush=True)
        out = json.load(open(path)) if os.path.exists(path) else {}
        out[name] = r; json.dump(out, open(path, "w"), indent=1)
