"""Scores the ground truth itself as if it were an engine's output (one line per truth segment).
Every metric must be perfect except where noted; this validates the engine-neutral extractor.
    .venv/bin/python -I bench/selftest.py work/fx"""
import json, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import metrics as M
fx = sys.argv[1]
docs = json.load(open(os.path.join(fx, "truth.json")))["documents"]
bad = 0
for k, d in docs.items():
    pages = [{"lines": [{"text": s["text"], "box": s["box"]} for s in p["segments"]]} for p in d["pages"]]
    problems = []
    if not any(p["geometric"] for p in d["pages"]):
        cer, wer = M.cer_wer(d["text"], M.reading_text(pages))
        if cer > 0: problems.append(f"cer={cer:.3f}")
    if any(p["geometric"] for p in d["pages"]):
        continue  # truth boxes are in the rotated frame; nothing to validate beyond the generator
    a = M.amounts(d["amounts"], M.reading_text(pages), d["lang"])
    if a["exact"] != a["total"] or a["symbol_ok"] != a["symbol_total"]: problems.append(f"amounts {a['exact']}/{a['total']} sym {a['symbol_ok']}/{a['symbol_total']} {a['misses'][:3]}")
    f = M.field_scores(d["fields"], M.extract_fields(pages, d["lang"]))
    if not all(f.values()): problems.append(f"fields {f} got={M.extract_fields(pages, d['lang'])} want={d['fields']}")
    if d["rows"]:
        ok, n, found = M.statement_rows(pages, d["lang"], d["rows"], d.get("negative_style") == "columns")
        if ok != n: problems.append(f"rows {ok}/{n} found {found}")
    if problems:
        bad += 1; print(k, d["degradation"], *problems, sep="\n   ")
print(f"{bad} of {len(docs)} documents not perfect")
