"""H5: writes results/h5-engines/index.json, results/h5-engines/truth/<doc>.json and baseline.json from the per-engine files,
and prints the baseline table.

    .venv/bin/python -I h5/report.py

Definitions (all engine-neutral):
- text metrics: bench/metrics.py reading_text (row grouping by y-centre) vs the truth text; CER/WER after NFKC + whitespace normalisation;
  word accuracy = mean over documents of 1 - min(1, WER). Macro mean over documents. (Space-grouped thousands such as French '1 234,56' are not joined into one token: both truth and OCR are tokenised the same way, so the token is '234,56'.)
- numeric tokens: amounts (digits with a 2-digit decimal part, grouping separators allowed) and dates (d/m/y with / . - separators, or CJK y年m月d日),
  signs and currency symbols ignored. A truth token is "exactly matched" when the OCR text contains the same token string (multiset, separators
  and spaces inside the token removed). Recall = matched/truth (micro over tokens); precision = matched/OCR tokens.
- pairwise: OCR tokens of two engines on the same image are aligned by box overlap (token boxes are the line box cut proportionally to character
  offsets; vertical overlap >= 50 % of the smaller height and horizontal overlap >= 30 % of the smaller width, greedy by overlap area). For aligned
  pairs: agree = identical token; agree_wrong = identical and NOT a truth token of that document (token string absent from the truth token set);
  agree_right = identical and a truth token. disagree = different strings.
"""
import gzip, json, os, re, sys, unicodedata
from collections import Counter, defaultdict
from itertools import combinations

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(HERE, "bench"))
import metrics as M  # noqa: E402

OUT = os.path.join(HERE, "results", "h5-engines")
DATE = re.compile(r"\d{4} ?年 ?\d{1,2} ?月 ?\d{1,2} ?日|(?<![\d.,/\-])\d{1,4}[/.\-]\d{1,2}[/.\-]\d{1,4}(?![\d])")
AMOUNT = re.compile(r"(?<![\d.,])(?:\d{1,3}(?:[.,']\d{3})+|\d+)[.,]\d{2}(?!\d)")


def line_tokens(text):
    """[(token, start, end, kind)] in one line."""
    t = unicodedata.normalize("NFKC", text)
    out, taken = [], []
    for kind, rx in (("date", DATE), ("amount", AMOUNT)):
        for m in rx.finditer(t):
            if any(m.start() < e and s < m.end() for s, e in taken):
                continue
            taken.append((m.start(), m.end()))
            out.append((re.sub(r"[ ']", "", m.group(0)), m.start(), m.end(), kind))
    return sorted(out, key=lambda x: x[1])


def page_tokens(page):
    """OCR tokens with boxes [x0,y0,x1,y1] (line box cut by character offsets)."""
    res = []
    for l in page["lines"]:
        n = max(1, len(unicodedata.normalize("NFKC", l["text"])))
        for tok, s, e, kind in line_tokens(l["text"]):
            res.append({"t": tok, "kind": kind, "box": [l["x"] + l["width"] * s / n, l["y"], l["x"] + l["width"] * e / n, l["y"] + l["height"]]})
    return res


def ocr_pages_for_metrics(pages):
    return [{"lines": [{"text": l["text"], "box": [l["x"], l["y"], l["x"] + l["width"], l["y"] + l["height"]]} for l in p["lines"]]} for p in pages]


def align(a, b):
    cand = []
    for i, x in enumerate(a):
        for j, y in enumerate(b):
            ox = min(x["box"][2], y["box"][2]) - max(x["box"][0], y["box"][0])
            oy = min(x["box"][3], y["box"][3]) - max(x["box"][1], y["box"][1])
            hx, hy = min(x["box"][3] - x["box"][1], y["box"][3] - y["box"][1]), min(x["box"][2] - x["box"][0], y["box"][2] - y["box"][0])
            if ox > 0 and oy > 0 and oy >= 0.5 * hx and ox >= 0.3 * hy:
                cand.append((ox * oy, i, j))
    cand.sort(reverse=True)
    ua, ub, pairs = set(), set(), []
    for _, i, j in cand:
        if i not in ua and j not in ub:
            ua.add(i); ub.add(j); pairs.append((i, j))
    return pairs, len(a) - len(ua), len(b) - len(ub)


def main():
    docs = json.load(open(os.path.join(HERE, "work/h5/docs.json")))["documents"]
    engines = {}
    for f in sorted(os.listdir(OUT)):
        if f.endswith(".json.gz"):
            d = json.load(gzip.open(os.path.join(OUT, f), "rt"))
            engines[d["engine"]] = d
    # truth files
    os.makedirs(os.path.join(OUT, "truth"), exist_ok=True)
    ttok = {}
    for k, d in docs.items():
        tr = d["truth"]
        toks = [t[0] for line in tr["lines"] for t in line_tokens(line)]
        ttok[k] = Counter(toks)
        json.dump({"id": k, "lang": tr["lang"], "kind": tr["kind"], "lines": tr["lines"], "fields": tr["fields"], "amounts": tr["amounts"], "rows": tr["rows"],
                   "numeric_tokens": toks, "segments": tr["segments"]}, open(os.path.join(OUT, "truth", k.replace("#", "_") + ".json"), "w"), ensure_ascii=False)
    # index
    index = []
    for name, e in engines.items():
        for k, r in sorted(e["results"].items()):
            d = docs[k]
            index.append({"id": k, "document": d["base"], "variant": d["variant"], "class": d["cls"], "engine": name,
                          "path": f"results/h5-engines/{name}.json.gz", "key": f"results.{k}.result", "image": os.path.relpath(d["file"], os.path.join(HERE, "..", "..")),
                          "image_size": [d["width"], d["height"]], "ms": round(r["ms"], 1), "errors": [x.get("code") for x in r["result"]["errors"]],
                          "truth": f"results/h5-engines/truth/{k.replace('#', '_')}.json", "variant_params": d.get("params")})
    json.dump({"note": "All outputs are REAL engine output on SYNTHETIC documents. path = per-engine gzip file; key = path inside it.", "entries": index}, open(os.path.join(OUT, "index.json"), "w"), indent=0, ensure_ascii=False)

    # per engine x class
    per = defaultdict(lambda: defaultdict(lambda: {"n": 0, "cer": 0, "wer": 0, "wacc": 0, "ms": 0, "tt": 0, "tm": 0, "ot": 0, "empty": 0, "dt": 0, "dm": 0, "at": 0, "am": 0}))
    toks = {n: {} for n in engines}
    for name, e in engines.items():
        for k, r in e["results"].items():
            d = docs[k]
            pages = r["result"]["pages"]
            cer, wer = M.cer_wer(d["truth"]["text"], M.reading_text(ocr_pages_for_metrics(pages)))
            pt = [t for p in pages for t in page_tokens(p)]
            toks[name][k] = pt
            oc = Counter(t["t"] for t in pt)
            kinds = {t["t"]: t["kind"] for t in pt}
            tc = ttok[k]
            matched = sum(min(c, oc.get(t, 0)) for t, c in tc.items())
            dts = {t for line in d["truth"]["lines"] for t, _, _, kd in line_tokens(line) if kd == "date"}
            dt = sum(c for t, c in tc.items() if t in dts); dm = sum(min(c, oc.get(t, 0)) for t, c in tc.items() if t in dts)
            for cls in (d["cls"], "ALL"):
                a = per[name][cls]
                a["n"] += 1; a["cer"] += cer; a["wer"] += wer; a["wacc"] += 1 - min(1, wer); a["ms"] += r["ms"]
                a["tt"] += sum(tc.values()); a["tm"] += matched; a["ot"] += sum(oc.values()); a["empty"] += (not pt and not pages)
                a["dt"] += dt; a["dm"] += dm; a["at"] += sum(tc.values()) - dt; a["am"] += matched - dm
    base = {"engines": {}, "pairs": {}, "definitions": __doc__}
    rows = []
    for name in engines:
        base["engines"][name] = {}
        for cls, a in sorted(per[name].items()):
            n = a["n"]
            row = {"docs": n, "cer": a["cer"] / n, "wer": a["wer"] / n, "word_acc": a["wacc"] / n, "mean_ms": a["ms"] / n,
                   "num_recall": a["tm"] / a["tt"] if a["tt"] else None, "num_precision": a["tm"] / a["ot"] if a["ot"] else None,
                   "amount_recall": a["am"] / a["at"] if a["at"] else None, "date_recall": a["dm"] / a["dt"] if a["dt"] else None,
                   "truth_tokens": a["tt"]}
            base["engines"][name][cls] = row
    # pairwise
    for A, B in combinations(engines, 2):
        agg = defaultdict(lambda: Counter())
        for k in set(toks[A]) & set(toks[B]):
            cls = docs[k]["cls"]
            truth = set(ttok[k])
            pairs, onlyA, onlyB = align(toks[A][k], toks[B][k])
            for c in (cls, "ALL"):
                g = agg[c]
                g["docs"] += 1; g["truth_tokens"] += sum(ttok[k].values()); g["aligned"] += len(pairs); g["only_A"] += onlyA; g["only_B"] += onlyB
                for i, j in pairs:
                    x, y = toks[A][k][i]["t"], toks[B][k][j]["t"]
                    if x == y:
                        g["agree"] += 1
                        g["agree_right" if x in truth else "agree_wrong"] += 1
                    else:
                        g["disagree"] += 1
                        g["disagree_one_right"] += (x in truth) != (y in truth)
                        g["disagree_both_wrong"] += (x not in truth) and (y not in truth)
        out = {}
        for c, g in agg.items():
            g = dict(g)
            g["agree_rate"] = g.get("agree", 0) / g["aligned"] if g["aligned"] else None
            g["agree_wrong_share_of_agree"] = g.get("agree_wrong", 0) / g["agree"] if g.get("agree") else None
            g["agree_wrong_per_aligned"] = g.get("agree_wrong", 0) / g["aligned"] if g["aligned"] else None
            g["agree_wrong_per_truth_token"] = g.get("agree_wrong", 0) / g["truth_tokens"] if g["truth_tokens"] else None
            out[c] = g
        base["pairs"][f"{A}|{B}"] = out
    json.dump(base, open(os.path.join(OUT, "baseline.json"), "w"), indent=1, ensure_ascii=False)

    # printed tables
    classes = ["ALL", "clean", "multilingual", "complex", "orig-degraded", "h5-lowq", "h5-skewblur"]
    print(f"{len(index)} (document,engine) runs; engines: {', '.join(engines)}")
    for cls in classes:
        print(f"\n== class {cls}  (CER %, word acc %, numeric recall %, amount recall %, date recall %, numeric precision %, mean ms/doc)")
        print(f"{'engine':20s} {'docs':>4s} {'CER':>6s} {'wordAcc':>7s} {'numRec':>6s} {'amtRec':>6s} {'dateRec':>7s} {'numPrec':>7s} {'ms':>7s}")
        for name in engines:
            r = base["engines"][name].get(cls)
            if r:
                f = lambda v: f"{100*v:6.1f}" if v is not None else "   n/a"
                print(f"{name:20s} {r['docs']:4d} {f(r['cer'])} {f(r['word_acc']):>7s} {f(r['num_recall'])} {f(r['amount_recall'])} {f(r['date_recall']):>7s} {f(r['num_precision']):>7s} {r['mean_ms']:7.0f}")
    print("\n== pairwise numeric-token agreement, ALL classes: aligned, agree %, agree&wrong (count, % of agreed, per truth token %), disagree")
    for p, v in base["pairs"].items():
        g = v.get("ALL")
        if g:
            print(f"{p:42s} aligned {g['aligned']:5d} agree {100*(g['agree_rate'] or 0):5.1f}%  agree&wrong {g.get('agree_wrong',0):4d} ({100*(g['agree_wrong_share_of_agree'] or 0):4.1f}% of agreed, {100*(g['agree_wrong_per_truth_token'] or 0):4.2f}% of truth tokens)  disagree {g.get('disagree',0)}")


if __name__ == "__main__":
    main()
