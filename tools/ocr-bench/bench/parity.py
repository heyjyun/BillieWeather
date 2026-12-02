"""Does the no-Python pipeline reproduce the Python reference? Compares two raw result files line by line.
    .venv/bin/python -I bench/parity.py rapid-v6small onnx-node-v6small [more pairs...]  -> results/parity.json
For each document: lines are paired by best box IoU; reports the share of reference lines that have a
partner (IoU >= 0.5), the share of paired lines with identical text (after NFKC), mean IoU, and the CER
of the candidate's reading-order text against the reference's reading-order text."""
import json, os, sys, unicodedata
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import metrics as M
HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
def load(e): return {json.loads(l)["id"]: json.loads(l) for l in open(os.path.join(HERE, "results", "raw", f"{e}.jsonl")) if l.strip()}
def iou(a, b):
    i = M._inter(a, b); u = M._area(a) + M._area(b) - i
    return i / u if u else 0.0
truth = json.load(open(os.path.join(HERE, "fixtures", "truth.json")))["documents"]
out = {}
args = sys.argv[1:]
for ref_name, cand_name in zip(args[::2], args[1::2]):
    ref, cand = load(ref_name), load(cand_name)
    tiers = {}
    diffs = []
    for k in ref:
        if k not in cand or k not in truth: continue
        t = tiers.setdefault(truth[k]["tier"], {"docs": 0, "ref_lines": 0, "cand_lines": 0, "paired": 0, "same_text": 0, "iou_sum": 0.0, "edit": 0, "chars": 0, "identical_docs": 0})
        t["docs"] += 1
        rt, ct = M.norm(M.reading_text(ref[k]["pages"])), M.norm(M.reading_text(cand[k]["pages"]))
        t["edit"] += M.Levenshtein.distance(rt, ct); t["chars"] += len(rt); t["identical_docs"] += rt == ct
        for rp, cp in zip(ref[k]["pages"], cand[k]["pages"]):
            t["ref_lines"] += len(rp["lines"]); t["cand_lines"] += len(cp["lines"])
            used = set()
            for rl in rp["lines"]:
                best, bi = 0.0, None
                for i, cl in enumerate(cp["lines"]):
                    if i in used: continue
                    v = iou(rl["box"], cl["box"])
                    if v > best: best, bi = v, i
                if bi is not None and best >= 0.5:
                    used.add(bi); t["paired"] += 1; t["iou_sum"] += best
                    a, b = unicodedata.normalize("NFKC", rl["text"]), unicodedata.normalize("NFKC", cp["lines"][bi]["text"])
                    if a == b: t["same_text"] += 1
                    elif len(diffs) < 40: diffs.append({"doc": k, "ref": rl["text"], "cand": cp["lines"][bi]["text"]})
    for t in tiers.values():
        t["paired_pct"] = round(100 * t["paired"] / max(1, t["ref_lines"]), 2)
        t["same_text_pct_of_paired"] = round(100 * t["same_text"] / max(1, t["paired"]), 2)
        t["mean_iou"] = round(t.pop("iou_sum") / max(1, t["paired"]), 3)
        t["text_cer_vs_reference_pct"] = round(100 * t["edit"] / max(1, t["chars"]), 3)
    out[f"{cand_name} vs {ref_name}"] = {"tiers": tiers, "sample_differences": diffs}
    print(cand_name, "vs", ref_name)
    for g, t in tiers.items(): print("  ", g, {k: t[k] for k in ("docs", "identical_docs", "ref_lines", "cand_lines", "paired_pct", "same_text_pct_of_paired", "mean_iou", "text_cer_vs_reference_pct")})
json.dump(out, open(os.path.join(HERE, "results", "parity.json"), "w"), ensure_ascii=False, indent=1)
