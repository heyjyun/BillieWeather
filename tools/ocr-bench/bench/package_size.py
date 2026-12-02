"""Measures what each route adds to an application package: raw and gzip -9 bytes of every runtime
file and model. -> results/package_size.json
    .venv/bin/python -I bench/package_size.py"""
import gzip, json, os
HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
UNI = os.path.join(HERE, "..", "..", "clients", "universal", "node_modules")
def size(p):
    b = open(p, "rb").read()
    return {"bytes": len(b), "gzip": len(gzip.compress(b, 9))}
groups = {
    "tesseract_js_app_assets": [f"{UNI}/tesseract.js/dist/worker.min.js"] + [f"{UNI}/tesseract.js-core/tesseract-core-{v}.wasm.js" for v in ("lstm", "simd-lstm", "relaxedsimd-lstm")]
        + [f"{UNI}/@tesseract.js-data/{l}/4.0.0_best_int/{l}.traineddata.gz" for l in ("eng", "chi_sim", "chi_tra")],
    "ppocr_v6_small_models": [f"{HERE}/models/{m}" for m in ("PP-OCRv6_det_small.onnx", "PP-OCRv6_rec_small.onnx", "ch_ppocr_mobile_v2.0_cls_mobile.onnx", "PP-OCRv6_rec_small.dict.txt")],
    "ppocr_v6_tiny_models": [f"{HERE}/models/{m}" for m in ("PP-OCRv6_det_tiny.onnx", "PP-OCRv6_rec_tiny.onnx", "ch_ppocr_mobile_v2.0_cls_mobile.onnx", "PP-OCRv6_rec_tiny.dict.txt")],
    "korean_rec_addon": [f"{HERE}/models/{m}" for m in ("korean_PP-OCRv5_rec_mobile.onnx", "korean_PP-OCRv5_rec_mobile.dict.txt")],
    "textline_ori_cls_v5_alt": [f"{HERE}/models/ch_PP-LCNet_x0_25_textline_ori_cls_mobile.onnx"],
    "onnxruntime_web_wasm": [f"{HERE}/node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm", f"{HERE}/node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs", f"{HERE}/node_modules/onnxruntime-web/dist/ort.wasm.min.mjs"],
    "onnxruntime_native_macos_arm64": [f"{HERE}/node_modules/onnxruntime-node/bin/napi-v6/darwin/arm64/libonnxruntime.1.31.1.dylib"],
    "lab_pipeline_js_bundle": [f"{HERE}/onnx/onnx-runner.mjs"],
    "apple_vision_cli_binary": [f"{HERE}/bin/billie-vision-cli"],
}
out = {}
for g, files in groups.items():
    per = {os.path.basename(f): size(f) for f in files if os.path.exists(f)}
    out[g] = {"files": per, "bytes": sum(v["bytes"] for v in per.values()), "gzip": sum(v["gzip"] for v in per.values()), "missing": [os.path.basename(f) for f in files if not os.path.exists(f)]}
    print(f"{g:34s} {out[g]['bytes']/1e6:7.1f} MB  gzip {out[g]['gzip']/1e6:6.1f} MB  missing={out[g]['missing']}")
out["notes"] = {"other_platforms_measured_from_npm_1.31.1": open(os.path.join(HERE, "results", "ort-binary-sizes.txt")).read()}
json.dump(out, open(os.path.join(HERE, "results", "package_size.json"), "w"), indent=1)
