"""Downloads the ONNX models used by the benchmark into models/ (gitignored) and verifies SHA-256
against RapidOCR 3.10.0's registry (default_models.yaml). Writes models.lock.json.
    .venv/bin/python -I bench/fetch_models.py
The three models bundled inside the rapidocr wheel are copied from site-packages (no download)."""
import hashlib, json, os, shutil, sys, urllib.request
HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASE = "https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/onnx/"
MODELS = {
    # name: (path under BASE, sha256)
    "PP-OCRv6_det_small.onnx": ("PP-OCRv6/det/PP-OCRv6_det_small.onnx", "090f04abcd9d9a7498bc4ebf677e4cb9bdce1fe4197ddb7e529f1ef44e1ff94f"),
    "PP-OCRv6_rec_small.onnx": ("PP-OCRv6/rec/PP-OCRv6_rec_small.onnx", "6f327246b50388f3c176ae304bd95767ea6dc0c9ae92153ef8cbe210b3c14884"),
    "ch_ppocr_mobile_v2.0_cls_mobile.onnx": ("PP-OCRv4/cls/ch_ppocr_mobile_v2.0_cls_mobile.onnx", "e47acedf663230f8863ff1ab0e64dd2d82b838fceb5957146dab185a89d6215c"),
    "PP-OCRv6_det_tiny.onnx": ("PP-OCRv6/det/PP-OCRv6_det_tiny.onnx", "f42c0fbd294d95eac1a550e131b277dac97462c8025fa4b6c3cec1b7894bd3d5"),
    "PP-OCRv6_rec_tiny.onnx": ("PP-OCRv6/rec/PP-OCRv6_rec_tiny.onnx", "e16e242de5937ad92609223f19bc2aff3727ee40b095f996907c24749bad251b"),
    "ch_PP-OCRv5_det_mobile.onnx": ("PP-OCRv5/det/ch_PP-OCRv5_det_mobile.onnx", "4d97c44a20d30a81aad087d6a396b08f786c4635742afc391f6621f5c6ae78ae"),
    "ch_PP-OCRv5_rec_mobile.onnx": ("PP-OCRv5/rec/ch_PP-OCRv5_rec_mobile.onnx", "5825fc7ebf84ae7a412be049820b4d86d77620f204a041697b0494669b1742c5"),
    "korean_PP-OCRv5_rec_mobile.onnx": ("PP-OCRv5/rec/korean_PP-OCRv5_rec_mobile.onnx", "cd6e2ea50f6943ca7271eb8c56a877a5a90720b7047fe9c41a2e541a25773c9b"),
    "latin_PP-OCRv5_rec_mobile.onnx": ("PP-OCRv5/rec/latin_PP-OCRv5_rec_mobile.onnx", "b20bd37c168a570f583afbc8cd7925603890efbcdc000a59e22c269d160b5f5a"),
    "ch_PP-LCNet_x0_25_textline_ori_cls_mobile.onnx": ("PP-OCRv5/cls/ch_PP-LCNet_x0_25_textline_ori_cls_mobile.onnx", "54379ae5174d026780215fc748a7f31910dee36818e63d49e17dc598ecc82df7"),
}
def sha(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""): h.update(b)
    return h.hexdigest()
def main():
    out = os.path.join(HERE, "models"); os.makedirs(out, exist_ok=True)
    import rapidocr
    bundled = os.path.join(os.path.dirname(rapidocr.__file__), "models")
    lock = {}
    for name, (rel, digest) in MODELS.items():
        dest = os.path.join(out, name)
        if not os.path.exists(dest) or sha(dest) != digest:
            src = os.path.join(bundled, name)
            if os.path.exists(src):
                shutil.copyfile(src, dest)
            else:
                urllib.request.urlretrieve(BASE + rel, dest + ".part"); os.replace(dest + ".part", dest)
        got = sha(dest)
        if got != digest:
            sys.exit(f"SHA-256 mismatch for {name}: {got} != {digest}")
        lock[name] = {"url": BASE + rel, "sha256": got, "bytes": os.path.getsize(dest), "license": "Apache-2.0 (PaddleOCR weights, ONNX export by RapidAI)"}
        print(f"ok {name} {os.path.getsize(dest)}")
    with open(os.path.join(HERE, "models.lock.json"), "w") as f:
        json.dump(lock, f, indent=1, sort_keys=True)
main()
