"""H5: what each engine's own confidence says about its numeric tokens.

For every recognized line that carries a numeric token (2-decimal amount or date), the line's confidence is bucketed and
the tokens are checked against the document's truth tokens. Output: per engine and bucket, tokens and the share absent
from the truth. Real engines on synthetic images. Confidences are NOT comparable across engines; this table shows why.
"""
import gzip, json, re, os, sys, collections
D = os.path.join(os.path.dirname(__file__), "..", "results", "h5-engines")
TOK = re.compile(r"\d{1,3}(?:[.,]\d{3})*[.,]\d{2}(?!\d)|\d{1,4}[./-]\d{1,2}[./-]\d{1,4}")
BUCKETS = [(0.0, 0.4), (0.4, 0.6), (0.6, 0.8), (0.8, 0.9), (0.9, 0.95), (0.95, 0.99), (0.99, 1.01)]
out = {}
for name in sorted(os.listdir(D)):
    if not name.endswith(".json.gz"): continue
    engine = name[:-8]
    data = json.load(gzip.open(os.path.join(D, name), "rt"))["results"]
    table = collections.OrderedDict((f"{lo:.2f}-{min(hi,1):.2f}", [0, 0, 0]) for lo, hi in BUCKETS)
    for doc, entry in data.items():
        tp = os.path.join(D, "truth", doc + ".json")
        if not os.path.exists(tp) or not entry.get("result"): continue
        truth = set(json.load(open(tp))["numeric_tokens"])
        for page in entry["result"]["pages"]:
            for line in page["lines"]:
                c = line.get("confidence")
                toks = TOK.findall(line["text"])
                if c is None or not toks: continue
                for (lo, hi), key in zip(BUCKETS, table):
                    if lo <= c < hi:
                        table[key][0] += 1
                        table[key][1] += len(toks)
                        table[key][2] += sum(1 for t in toks if t not in truth)
    out[engine] = {k: {"lines": v[0], "tokens": v[1], "wrong": v[2], "wrong_pct": round(100 * v[2] / v[1], 2) if v[1] else None} for k, v in table.items()}
json.dump({"note": "Real engines on synthetic images. Line confidence vs numeric-token error (token absent from truth). Per engine; scales differ between engines.", "engines": out}, open(os.path.join(D, "calibration.json"), "w"), indent=1)
for e, t in out.items():
    print(e)
    for k, v in t.items():
        if v["tokens"]: print(f"   {k}  lines {v['lines']:5d} tokens {v['tokens']:5d} wrong {v['wrong']:4d} ({v['wrong_pct']}%)")
