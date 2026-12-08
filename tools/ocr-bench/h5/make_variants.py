"""H5: builds the document set under work/h5/ (gitignored): every committed fixture (symlinked) plus seeded
degraded variants of the single-page documents of the clean / multilingual / complex tiers.

    .venv/bin/python -I h5/make_variants.py [--seed 20261208]

Variant "lowq":     downscale 0.45-0.65, JPEG quality 22-40.
Variant "skewblur": rotation 1-3 deg either way (white/edge fill), Gaussian blur radius 0.7-1.3, contrast x0.45-0.7.
Writes work/h5/docs.json: {id: {file, base, variant, cls, truth}} where truth is the per-document ground truth
(text lines, fields, amounts, rows; segment boxes only for original and lowq images).
"""
import argparse, json, os, random
from PIL import Image, ImageEnhance, ImageFilter

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(HERE, "work", "h5")


def truth_of(d, files, scale=None, boxes=True):
    segs = []
    for p in d["pages"]:
        for s in p.get("segments", []):
            seg = {"text": s["text"], "row": s.get("row"), "field": s.get("field")}
            seg["box"] = [round(v * scale, 1) for v in s["box"]] if (boxes and scale and not p.get("geometric")) else None
            segs.append(seg)
    return {"lang": d["lang"], "kind": d["kind"], "text": d["text"], "lines": d["text"].split("\n"), "fields": d["fields"],
            "amounts": d["amounts"], "rows": d.get("rows", []), "segments": segs}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--seed", type=int, default=20261208)
    a = ap.parse_args()
    fx = os.path.join(HERE, "fixtures")
    truth = json.load(open(os.path.join(fx, "truth.json")))["documents"]
    os.makedirs(os.path.join(OUT, "img"), exist_ok=True)
    docs = {}
    for k, d in sorted(truth.items()):
        for i, f in enumerate(d["files"]):
            did = k if len(d["files"]) == 1 else f"{k}#p{i+1}"
            if len(d["files"]) > 1:
                continue  # multi-page documents: one OcrResult per page would need a per-page truth; kept out of this set
            docs[did] = {"file": os.path.join(fx, f), "base": k, "variant": "orig", "cls": d["tier"] if d["tier"] != "degraded" else "orig-degraded",
                         "truth": truth_of(d, [f], 1.0)}
    base = [k for k, d in sorted(truth.items()) if d["tier"] in ("clean", "multilingual", "complex") and len(d["files"]) == 1]
    for k in base:
        d = truth[k]
        rng = random.Random(f"{a.seed}:{k}")
        src = Image.open(os.path.join(fx, d["files"][0])).convert("RGB")
        # lowq
        s = rng.uniform(0.45, 0.65)
        im = src.resize((max(32, round(src.width * s)), max(32, round(src.height * s))), Image.LANCZOS)
        p = os.path.join(OUT, "img", f"{k}.lowq.jpg")
        q = rng.randint(22, 40)
        im.save(p, "JPEG", quality=q)
        docs[f"{k}~lowq"] = {"file": p, "base": k, "variant": "lowq", "cls": "h5-lowq", "params": {"scale": round(s, 3), "jpeg_quality": q}, "truth": truth_of(d, d["files"], s)}
        # skewblur
        ang = rng.choice([-1, 1]) * rng.uniform(1, 3)
        r = rng.uniform(0.7, 1.3)
        c = rng.uniform(0.45, 0.7)
        corner = src.getpixel((2, 2))
        im = src.rotate(ang, resample=Image.BICUBIC, expand=True, fillcolor=corner).filter(ImageFilter.GaussianBlur(r))
        im = ImageEnhance.Contrast(im).enhance(c)
        p = os.path.join(OUT, "img", f"{k}.skewblur.png")
        im.save(p)
        docs[f"{k}~skewblur"] = {"file": p, "base": k, "variant": "skewblur", "cls": "h5-skewblur", "params": {"angle_deg": round(ang, 2), "blur_radius": round(r, 2), "contrast": round(c, 2)}, "truth": truth_of(d, d["files"], None, boxes=False)}
    for v in docs.values():
        with Image.open(v["file"]) as im:
            v["width"], v["height"] = im.size
    json.dump({"seed": a.seed, "documents": docs}, open(os.path.join(OUT, "docs.json"), "w"), ensure_ascii=False, indent=1)
    from collections import Counter
    print(len(docs), "images", dict(Counter(v["cls"] for v in docs.values())))


if __name__ == "__main__":
    main()
