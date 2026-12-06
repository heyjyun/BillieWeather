"""Before/after comparison of two raw runs of the same engine on the same fixtures (Stage F, Agent A).

    .venv/bin/python -I bench/compare.py <before> <after> [--fixtures fixtures] [--json out.json]

<before>/<after> are raw run names (results/raw/<name>.jsonl, e.g. product-wasm or product-wasm@a3repro).
Prints, per tier and per degradation sub-tier, amounts exact %, statement rows exact %, CER % and critical
fields %, then every document that got worse on any of amounts, rows or critical fields (a regression), and
the documents that got better. Works for any tier, including stress / stressA, which score.py does not know.
"""
import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import score as S  # noqa: E402

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
KEYS = ("amount_exact", "rows_exact", "cer", "critical_fields")


def doc_numbers(sc):
    a = sc["amounts"]
    crit = [sc["fields"][k] for k in ("date", "currency", "total") if k in sc["fields"]]
    return {"amounts": a["exact"], "amounts_total": a["total"], "rows": sc["rows"]["ok"] if "rows" in sc else None,
            "crit": sum(crit), "crit_total": len(crit), "cer": round(100 * sc["cer"], 2)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("before")
    ap.add_argument("after")
    ap.add_argument("--fixtures", default=os.path.join(HERE, "fixtures"))
    ap.add_argument("--json", default="")
    a = ap.parse_args()
    truth = json.load(open(os.path.join(a.fixtures, "truth.json")))["documents"]
    runs = {}
    for name in (a.before, a.after):
        raw = S.load(name)
        if raw is None:
            raise SystemExit(f"missing results/raw/{name}.jsonl")
        runs[name] = {k: S.score_doc(truth[k], v) for k, v in raw.items() if k in truth}
    ids = sorted(set(runs[a.before]) & set(runs[a.after]))
    missing = sorted(set(truth) - set(ids))
    groups = {}
    for k in ids:
        d = truth[k]
        groups.setdefault(d["tier"], []).append(k)
        if d["degradation"] != "none":
            groups.setdefault(f"{d['tier']}:{d['degradation']}", []).append(k)
    out = {"before": a.before, "after": a.after, "fixtures": os.path.relpath(a.fixtures, HERE), "docs": len(ids), "missing": missing, "groups": {}, "regressions": [], "improvements": []}
    print(f"{a.before} -> {a.after}  ({len(ids)} documents{', missing ' + str(len(missing)) if missing else ''})")
    print(f"{'group':34} {'docs':>4}  " + "  ".join(f"{k:>22}" for k in KEYS))
    for g in sorted(groups, key=lambda g: (":" in g, g)):
        before = S.aggregate([(truth[k], runs[a.before][k]) for k in groups[g]])
        after = S.aggregate([(truth[k], runs[a.after][k]) for k in groups[g]])
        out["groups"][g] = {"before": {k: before.get(k) for k in KEYS}, "after": {k: after.get(k) for k in KEYS}, "docs": len(groups[g])}
        cells = [f"{str(before.get(k)):>9} -> {str(after.get(k)):>9}" for k in KEYS]
        print(f"{g:34} {len(groups[g]):>4}  " + "  ".join(f"{c:>22}" for c in cells))
    for k in ids:
        b, f = doc_numbers(runs[a.before][k]), doc_numbers(runs[a.after][k])
        worse = [m for m in ("amounts", "rows", "crit") if b[m] is not None and f[m] is not None and f[m] < b[m]]
        better = [m for m in ("amounts", "rows", "crit") if b[m] is not None and f[m] is not None and f[m] > b[m]]
        if worse:
            out["regressions"].append({"id": k, "worse": worse, "before": b, "after": f})
        if better:
            out["improvements"].append({"id": k, "better": better, "before": b, "after": f})
    print(f"\nregressions (amounts, rows or critical fields lower): {len(out['regressions'])}")
    for r in out["regressions"]:
        print(f"  {r['id']}: {r['worse']} {r['before']} -> {r['after']}")
    print(f"improvements: {len(out['improvements'])}")
    for r in out["improvements"]:
        print(f"  {r['id']}: {r['better']} {r['before']} -> {r['after']}")
    if a.json:
        json.dump(out, open(a.json, "w"), indent=1)


if __name__ == "__main__":
    main()
