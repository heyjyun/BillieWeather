"""In-run termination through the ONNX Runtime C API's RunOptions terminate flag, via Python onnxruntime 1.32.0 (the node binding does not expose it).
Run with the bench environment:  .venv/bin/python -I h9/cancel_py.py <dumpdir> > results/h9/cancel_py.json
For each model/input: baseline run time, then N runs in a thread; the main thread sets run_options.terminate = True after a delay spread over the
baseline duration and measures the time from setting the flag until the run call returns (raises)."""
import json, os, sys, threading, time
import numpy as np
import onnxruntime as ort

HERE = os.path.dirname(os.path.abspath(__file__)); MODELS = os.path.normpath(os.path.join(HERE, "..", "models"))
dump = os.path.abspath(sys.argv[1]); idx = json.load(open(os.path.join(dump, "index.json")))
def pick(stage, doc): return next(e for e in idx if e["stage"] == stage and e["doc"] == doc)
cases = [("det-small", "PP-OCRv6_det_small.onnx", pick("det", "en-statement-columns")), ("det-small", "PP-OCRv6_det_small.onnx", pick("det", "en-receipt-retail-1")),
         ("rec-small", "PP-OCRv6_rec_small.onnx", pick("rec", "en-receipt-retail-1"))]
out = {"onnxruntime_python": ort.__version__, "run_options_has_terminate": hasattr(ort.RunOptions(), "terminate"), "cases": []}
N = 16
for threads in (1, 4):
    so = ort.SessionOptions(); so.intra_op_num_threads = threads
    for name, f, e in cases:
        s = ort.InferenceSession(os.path.join(MODELS, f), so, providers=["CPUExecutionProvider"])
        x = np.fromfile(os.path.join(dump, e["file"]), dtype=np.float32).reshape(e["dims"]); feed = {s.get_inputs()[0].name: x}
        s.run(None, feed)
        base = []
        for _ in range(5):
            t = time.perf_counter(); s.run(None, feed); base.append((time.perf_counter() - t) * 1000)
        b = float(np.median(base)); lat = []; stopped = 0; finished = 0; errs = {}
        for i in range(N):
            ro = ort.RunOptions(); res = {}
            def work():
                try: s.run(None, feed, ro); res["ok"] = time.perf_counter()
                except Exception as ex: res["err"] = time.perf_counter(); res["msg"] = str(ex)[:80]
            th = threading.Thread(target=work); th.start()
            time.sleep(b / 1000 * (i + 0.5) / N); t_req = time.perf_counter(); ro.terminate = True; th.join()
            if "err" in res: stopped += 1; lat.append((res["err"] - t_req) * 1000); errs[res["msg"]] = errs.get(res["msg"], 0) + 1
            else: finished += 1
        out["cases"].append({"model": name, "dims": e["dims"], "doc": e["doc"], "intra_threads": threads, "baseline_run_ms_median": round(b, 1), "trials": N, "stopped_by_terminate": stopped,
                             "finished_before_flag_took_effect": finished, "flag_to_return_ms": {"median": round(float(np.median(lat)), 2), "max": round(max(lat), 2), "min": round(min(lat), 2)} if lat else None, "error_messages": errs})
print(json.dumps(out, indent=1))
