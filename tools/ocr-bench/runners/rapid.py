"""RapidOCR (Python reference) runner.

    .venv/bin/python -I runners/rapid.py <jobs.json> <config>

config: v6small | v6tiny | v5mobile | v5korean | v5latin  (det/rec/cls model files from models/).
Prints one JSON line per document: {id, ms, pages:[{page,width,height,lines:[{text,box,conf}]}]}.
ONNX Runtime CPU, intra-op threads 4, models loaded from local files only (no download)."""
import json
import os
import sys
import time

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
M = os.path.join(HERE, "models")

CONFIGS = {
    "v6small": ("PP-OCRv6_det_small.onnx", "PP-OCRv6_rec_small.onnx"),
    "v6tiny": ("PP-OCRv6_det_tiny.onnx", "PP-OCRv6_rec_tiny.onnx"),
    "v5mobile": ("ch_PP-OCRv5_det_mobile.onnx", "ch_PP-OCRv5_rec_mobile.onnx"),
    "v5korean": ("ch_PP-OCRv5_det_mobile.onnx", "korean_PP-OCRv5_rec_mobile.onnx"),
    "v5latin": ("ch_PP-OCRv5_det_mobile.onnx", "latin_PP-OCRv5_rec_mobile.onnx"),
}


def main():
    jobs_path, config = sys.argv[1], sys.argv[2]
    det, rec = CONFIGS[config]
    from rapidocr import RapidOCR
    params = {
        "Global.log_level": "error",
        "Det.model_path": os.path.join(M, det),
        "Rec.model_path": os.path.join(M, rec),
        "Cls.model_path": os.path.join(M, "ch_ppocr_mobile_v2.0_cls_mobile.onnx"),
        "EngineConfig.onnxruntime.intra_op_num_threads": 4,
        "EngineConfig.onnxruntime.inter_op_num_threads": 1,
    }
    from rapidocr.utils.typings import LangRec, ModelType, OCRVersion
    version = OCRVersion.PPOCRV6 if config.startswith("v6") else OCRVersion.PPOCRV5
    mtype = ModelType.SMALL if config == "v6small" else ModelType.TINY if config == "v6tiny" else ModelType.MOBILE
    params.update({"Det.ocr_version": version, "Rec.ocr_version": version, "Det.model_type": mtype, "Rec.model_type": mtype})
    if config == "v5korean":
        params["Rec.lang_type"] = LangRec.KOREAN
    elif config == "v5latin":
        params["Rec.lang_type"] = LangRec.LATIN
    engine = RapidOCR(params=params)
    from PIL import Image
    for job in json.load(open(jobs_path)):
        started = time.perf_counter()
        pages, errors = [], []
        for i, path in enumerate(job["files"]):
            try:
                with Image.open(path) as im:
                    w, h = im.size
                out = engine(path)
                lines = []
                if out.boxes is not None:
                    for box, txt, score in zip(out.boxes, out.txts, out.scores):
                        xs, ys = [float(p[0]) for p in box], [float(p[1]) for p in box]
                        lines.append({"text": txt, "box": [min(xs), min(ys), max(xs), max(ys)], "conf": float(score)})
                pages.append({"page": i + 1, "width": w, "height": h, "lines": lines})
            except Exception as e:  # corrupted input etc.
                errors.append({"page": i + 1, "code": type(e).__name__, "message": str(e)[:200]})
        print(json.dumps({"id": job["id"], "ms": (time.perf_counter() - started) * 1000, "pages": pages, "errors": errors}, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
