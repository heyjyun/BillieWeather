"""Core ML execution provider probe with the bench's Python onnxruntime (1.32.0).
Run with the bench environment:  .venv/bin/python -I h9/coreml_py.py <dumpdir> [model-name,...]
Each model/provider configuration runs in a fresh child process so the native log can be captured per configuration.
Raw output: ../results/h9/coreml_py.json, filtered native logs: ../results/h9/coreml-logs/py.*.txt
"""
import json, os, re, subprocess, sys, time
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
MODELS = os.path.normpath(os.path.join(HERE, "..", "models"))
OUT = os.path.normpath(os.path.join(HERE, "..", "results", "h9"))

def child(model, providers, dump, stage):
    import onnxruntime as ort
    idx = [e for e in json.load(open(os.path.join(dump, "index.json"))) if e["stage"] == stage]
    so = ort.SessionOptions(); so.log_severity_level = 0; so.log_verbosity_level = 1; so.intra_op_num_threads = 4
    res = {"onnxruntime": ort.__version__, "model": model, "providers_requested": providers, "stage": stage}
    try:
        cpu_so = ort.SessionOptions(); cpu_so.intra_op_num_threads = 4
        cpu = ort.InferenceSession(model, cpu_so, providers=["CPUExecutionProvider"])
        t = time.perf_counter(); s = ort.InferenceSession(model, so, providers=[tuple(p) if isinstance(p, list) else p for p in providers]); res["create_first_ms"] = round((time.perf_counter() - t) * 1000)
        res["session_providers"] = s.get_providers()
        t = time.perf_counter(); s2 = ort.InferenceSession(model, so, providers=[tuple(p) if isinstance(p, list) else p for p in providers]); res["create_second_ms"] = round((time.perf_counter() - t) * 1000); del s2
        res["inputs"] = []
        for e in idx:
            x = np.fromfile(os.path.join(dump, e["file"]), dtype=np.float32).reshape(e["dims"])
            name = s.get_inputs()[0].name
            r = cpu.run(None, {name: x})[0]
            t = time.perf_counter(); o = s.run(None, {name: x})[0]; first = (time.perf_counter() - t) * 1000
            warm = []; cw = []
            for _ in range(7):
                t = time.perf_counter(); s.run(None, {name: x}); warm.append((time.perf_counter() - t) * 1000)
                t = time.perf_counter(); cpu.run(None, {name: x}); cw.append((time.perf_counter() - t) * 1000)
            item = {"doc": e["doc"], "dims": e["dims"], "first_run_ms": round(first, 1), "warm_median_ms": round(float(np.median(warm)), 1), "cpu_t4_median_ms": round(float(np.median(cw)), 1),
                    "max_abs_diff": float(np.abs(r - o).max()), "mean_abs_diff": float(np.abs(r - o).mean())}
            if stage == "rec":
                item["argmax_steps_differing"] = int((r.argmax(-1) != o.argmax(-1)).sum()); item["argmax_steps_total"] = int(r.argmax(-1).size)
            res["inputs"].append(item)
    except Exception as ex:  # noqa: BLE001
        res["error"] = repr(ex)[:700]
    print(json.dumps(res))

def main():
    if sys.argv[1] == "--child":
        child(sys.argv[2], json.loads(sys.argv[3]), sys.argv[4], sys.argv[5]); return
    dump = os.path.abspath(sys.argv[1]); only = sys.argv[2].split(",") if len(sys.argv) > 2 else None
    models = [("det-small", "PP-OCRv6_det_small.onnx", "det"), ("cls", "ch_ppocr_mobile_v2.0_cls_mobile.onnx", "cls"), ("rec-small", "PP-OCRv6_rec_small.onnx", "rec"), ("det-tiny", "PP-OCRv6_det_tiny.onnx", "det"), ("rec-tiny", "PP-OCRv6_rec_tiny.onnx", "rec")]
    eps = [("py-coreml-default", [["CoreMLExecutionProvider", {}]]),
           ("py-coreml-mlprogram-all", [["CoreMLExecutionProvider", {"ModelFormat": "MLProgram", "MLComputeUnits": "ALL"}]]),
           ("py-coreml-mlprogram-static-all", [["CoreMLExecutionProvider", {"ModelFormat": "MLProgram", "MLComputeUnits": "ALL", "RequireStaticInputShapes": "1"}]]),
           ("py-coreml-mlprogram-cpu-only", [["CoreMLExecutionProvider", {"ModelFormat": "MLProgram", "MLComputeUnits": "CPUOnly"}]])]
    os.makedirs(os.path.join(OUT, "coreml-logs"), exist_ok=True)
    results = []
    for mname, f, stage in models:
        if only and mname not in only: continue
        for ename, ep in eps:
            before = subprocess.run(["uptime"], capture_output=True, text=True).stdout.strip().split("load averages: ")[-1]
            r = subprocess.run([sys.executable, "-I", os.path.abspath(__file__), "--child", os.path.join(MODELS, f), json.dumps(ep), dump, stage], capture_output=True, text=True, timeout=900)
            try: j = json.loads(r.stdout.strip().splitlines()[-1])
            except Exception: j = {"error": "no JSON: " + (r.stdout + r.stderr)[-400:], "status": r.returncode}
            lines = [l for l in r.stderr.splitlines() if re.search(r"CoreML|coreml|partition|Node placements|nodes in the graph|placed on|Fallback|dynamic|not supported|unsupported", l, re.I)]
            summ = [re.sub(r"^.*\] ", "", l)[:260] for l in lines if re.search(r"number of partitions|number of nodes|Number of nodes|placed on|Node placements", l)][:12]
            open(os.path.join(OUT, "coreml-logs", f"py.{mname}.{ename}.txt"), "w").write("\n".join(lines[:400]))
            results.append({"model": mname, "ep": ename, "load_before": before, "log_summary": summ, "log_lines_total": len(lines), "status": r.returncode, **j})
            print(mname, ename, j.get("error", f"create {j.get('create_first_ms')}/{j.get('create_second_ms')} ms")[:140], file=sys.stderr)
            json.dump({"onnxruntime_python": j.get("onnxruntime"), "results": results}, open(os.path.join(OUT, "coreml_py.json"), "w"), indent=1)

main()
