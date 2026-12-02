"""Scores raw engine output against truth and writes per-engine metrics plus summary tables.

    .venv/bin/python -I bench/score.py [--fixtures work/fx] [engines...]

Outputs results/metrics/<engine>.json (per document), results/summary.json, results/summary.csv and
results/tables.md. Composite engines "<a>+ko" use the Korean recogniser's output for Korean documents
(a language-hint route), everything else from <a>.
Tiers are reported separately and never blended: clean, multilingual, degraded (and per degradation),
complex. Owner targets (reference only): amounts >= 99 % exact and critical fields >= 98 % on clean
supported fixtures; warm receipt/screenshot <= 2 s.
"""
import argparse
import csv
import json
import os
import statistics
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import metrics as M  # noqa: E402

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(HERE, "results", "raw")
COMPOSITES = {"rapid-v6small+ko": ("rapid-v6small", "rapid-v5korean"), "onnx-node-v6small+ko": ("onnx-node-v6small", "onnx-node-v5korean")}


def load(engine):
    path = os.path.join(RAW, f"{engine}.jsonl")
    if not os.path.exists(path):
        return None
    return {json.loads(l)["id"]: json.loads(l) for l in open(path) if l.strip()}


def score_doc(d, rec):
    pages = rec["pages"]
    if d["lang"] == "zh-Hant" and rec.get("variant_zh_Hant"):
        pages = rec["variant_zh_Hant"]
    text = M.reading_text(pages)
    cer, wer = M.cer_wer(d["text"], text)
    out = {"cer": cer, "wer": wer, "errors": rec.get("errors") or [], "ms": rec.get("ms"), "lines": sum(len(p["lines"]) for p in pages)}
    geometric = any(p["geometric"] for p in d["pages"])
    if not geometric and len(pages) == len(d["pages"]):
        f = n = c = k = g = t = 0
        for tp, op in zip(d["pages"], pages):
            a, b, cc, kk = M.detection(tp["segments"], op["lines"])
            f, n, c, k = f + a, n + b, c + cc, k + kk
            gg, tt = M.reading_order(tp["segments"], op["lines"])
            g, t = g + gg, t + tt
        out["det"] = {"found": f, "truth": n, "correct": c, "pred": k}
        out["order"] = {"good": g, "pairs": t}
    out["amounts"] = M.amounts(d["amounts"], text, d["lang"])
    got = M.extract_fields(pages, d["lang"])
    out["fields"] = M.field_scores(d["fields"], got)
    out["fields_got"] = got
    if d["rows"]:
        ok, n, found = M.statement_rows(pages, d["lang"], d["rows"], d.get("negative_style") == "columns")
        out["rows"] = {"ok": ok, "truth": n, "found": found}
    return out


def pct(a, b):
    return None if not b else round(100.0 * a / b, 1)


def aggregate(items):
    """items: list of (doc, score). Micro-averaged where counts exist."""
    if not items:
        return None
    s = [x for _, x in items]
    agg = {"docs": len(s)}
    tchars = [len(M.norm(d["text"])) for d, _ in items]
    agg["cer"] = round(100 * sum(x["cer"] * n for x, n in zip(s, tchars)) / max(1, sum(tchars)), 2)
    agg["cer_median_doc"] = round(100 * statistics.median(x["cer"] for x in s), 2)
    latin = [(x, len(M.norm(d["text"]).split())) for d, x in items if d["lang"] in ("en", "es", "fr", "de")]
    agg["wer_latin"] = round(100 * sum(x["wer"] * n for x, n in latin) / max(1, sum(n for _, n in latin)), 2) if latin else None
    det = [x["det"] for x in s if "det" in x]
    if det:
        agg["det_recall"] = pct(sum(x["found"] for x in det), sum(x["truth"] for x in det))
        agg["det_precision"] = pct(sum(x["correct"] for x in det), sum(x["pred"] for x in det))
    order = [x["order"] for x in s if "order" in x]
    if order:
        agg["reading_order"] = pct(sum(x["good"] for x in order), sum(x["pairs"] for x in order))
    a = [x["amounts"] for x in s]
    tot = sum(x["total"] for x in a)
    agg["amounts_total"] = tot
    agg["amount_exact"] = pct(sum(x["exact"] for x in a), tot)
    for k in ("sign", "decimal", "digit", "dropped"):
        agg[f"amount_err_{k}"] = sum(x[k] for x in a)
    agg["symbol_total"] = sum(x["symbol_total"] for x in a)
    agg["symbol_ok"] = pct(sum(x["symbol_ok"] for x in a), agg["symbol_total"])
    for k in ("merchant", "date", "currency", "total"):
        v = [x["fields"][k] for x in s if k in x["fields"]]
        agg[f"field_{k}"] = pct(sum(v), len(v))
        agg[f"field_{k}_n"] = len(v)
    crit = [x["fields"][k] for x in s for k in ("date", "currency", "total") if k in x["fields"]]
    agg["critical_fields"] = pct(sum(crit), len(crit))
    rows = [x["rows"] for x in s if "rows" in x]
    if rows:
        agg["rows_exact"] = pct(sum(r["ok"] for r in rows), sum(r["truth"] for r in rows))
        agg["rows_truth"] = sum(r["truth"] for r in rows)
    agg["docs_with_errors"] = sum(1 for x in s if x["errors"])
    return agg


LATENCY_IDS = ["en-receipt-retail-1", "en-receipt-retail-2", "en-receipt-restaurant-1", "en-receipt-restaurant-2", "en-receipt-grocery-1", "en-receipt-grocery-2",
               "en-screen-bank-light", "en-screen-bank-dark", "en-screen-card-light", "en-screen-card-dark", "en-screen-invest-light", "en-screen-invest-dark",
               "zh-Hans-receipt-grocery", "zh-Hans-screen-bank-light", "es-receipt-grocery", "ja-screen-card-dark", "en-statement-columns", "en-statement-minus"]


def latency(items, perf):
    ms = [x["ms"] for d, x in items if x.get("ms") is not None and d["kind"].startswith(("receipt", "screen")) and d["tier"] in ("clean", "multilingual")]
    ms_all = [x["ms"] for d, x in items[1:] if x.get("ms") is not None]
    out = {}
    if ms:
        warm = ms[1:] if len(ms) > 1 else ms
        warm.sort()
        out["warm_receipt_screen_median_ms"] = round(statistics.median(warm))
        out["warm_receipt_screen_p95_ms"] = round(warm[min(len(warm) - 1, int(round(0.95 * (len(warm) - 1))))])
        out["warm_receipt_screen_n"] = len(warm)
    st = [x["ms"] / len(d["files"]) for d, x in items if x.get("ms") is not None and d["kind"].startswith(("statement", "mixed"))]
    if st:
        out["statement_page_median_ms"] = round(statistics.median(st))
    if ms_all:
        out["all_docs_median_ms"] = round(statistics.median(ms_all))
    if perf:
        cold = [c["first_result_s"] for c in perf.get("cold", []) if c.get("first_result_s")]
        out["cold_first_result_s_median"] = round(statistics.median(cold), 2) if cold else None
        out["cold_runs"] = len(cold)
        out["peak_rss_mb"] = round(perf["peak_rss_mb"])
        out["cold_peak_rss_mb"] = round(max((c["peak_rss_mb"] for c in perf.get("cold", [])), default=0))
        out["cpu_utilisation"] = round(perf["cpu_utilisation"], 2) if perf.get("cpu_utilisation") else None
        out["docs_returned"] = f'{perf["documents"]}/{perf["expected"]}'
        out["returncode"] = perf["returncode"]
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("engines", nargs="*")
    ap.add_argument("--fixtures", default=os.path.join(HERE, "fixtures"))
    a = ap.parse_args()
    truth = json.load(open(os.path.join(a.fixtures, "truth.json")))["documents"]
    engines = a.engines or sorted({f[:-6] for f in os.listdir(RAW) if f.endswith(".jsonl") and "@" not in f and ".failed" not in f}) + [c for c, (x, y) in COMPOSITES.items() if os.path.exists(os.path.join(RAW, f"{x}.jsonl")) and os.path.exists(os.path.join(RAW, f"{y}.jsonl"))]
    os.makedirs(os.path.join(HERE, "results", "metrics"), exist_ok=True)
    summary = {}
    for e in engines:
        if e in COMPOSITES:
            base, ko = (load(x) for x in COMPOSITES[e])
            raw = dict(base)
            for k, v in ko.items():
                if truth[k]["lang"] == "ko":
                    raw[k] = v
            perf = None
        else:
            raw = load(e)
            pp = os.path.join(RAW, f"{e}.perf.json")
            perf = json.load(open(pp)) if os.path.exists(pp) else None
        if not raw:
            continue
        per_doc = {}
        items = []
        for k in sorted(raw, key=lambda k: list(raw).index(k)):
            if k not in truth:
                continue
            sc = score_doc(truth[k], raw[k])
            per_doc[k] = sc
            items.append((truth[k], sc))
        with open(os.path.join(HERE, "results", "metrics", f"{e}.json"), "w") as fh:  # one document per line
            fh.write("{\n" + ",\n".join(f"{json.dumps(k)}: {json.dumps(v, ensure_ascii=False, default=str)}" for k, v in per_doc.items()) + "\n}\n")
        groups = {"clean": [], "multilingual": [], "degraded": [], "complex": []}
        for d, sc in items:
            groups[d["tier"]].append((d, sc))
            if d["tier"] == "degraded":
                groups.setdefault(f"degraded:{d['degradation']}", []).append((d, sc))
            if d["tier"] == "multilingual":
                groups.setdefault(f"lang:{d['lang']}", []).append((d, sc))
            if d["tier"] in ("clean", "multilingual"):
                groups.setdefault(f"kind:{d['kind'].split('_')[0]}", []).append((d, sc))
        summary[e] = {"tiers": {g: aggregate(v) for g, v in groups.items() if v}, "perf_full_run": latency(items, perf)}
        lat = load(f"{e}@latency")
        if lat:  # dedicated latency run on a fixed subset (bench/latency.sh), taken when the machine was quieter
            lp = json.load(open(os.path.join(RAW, f"{e}@latency.perf.json")))
            litems = [(truth[k], {"ms": v.get("ms")}) for k, v in lat.items() if k in truth]
            summary[e]["perf"] = latency(litems, lp)
            summary[e]["perf"]["loadavg_1m_before_after"] = [round(lp["loadavg_before"][0], 1), round(lp["loadavg_after"][0], 1)]
        else:
            summary[e]["perf"] = summary[e]["perf_full_run"]
    for f in sorted(os.listdir(RAW)):  # latency-only configurations (no full accuracy run)
        if f.endswith("@latency.jsonl") and f[:-len("@latency.jsonl")] not in summary and not a.engines:
            e = f[:-len("@latency.jsonl")]
            lat = load(f"{e}@latency")
            lp = json.load(open(os.path.join(RAW, f"{e}@latency.perf.json")))
            perf = latency([(truth[k], {"ms": v.get("ms")}) for k, v in lat.items() if k in truth], lp)
            perf["loadavg_1m_before_after"] = [round(lp["loadavg_before"][0], 1), round(lp["loadavg_after"][0], 1)]
            summary[e] = {"tiers": {}, "perf": perf}
    json.dump(summary, open(os.path.join(HERE, "results", "summary.json"), "w"), indent=1)
    cols = ["docs", "cer", "wer_latin", "det_recall", "det_precision", "reading_order", "amount_exact", "amount_err_sign", "amount_err_decimal", "amount_err_digit", "amount_err_dropped", "symbol_ok",
            "field_merchant", "field_date", "field_currency", "field_total", "critical_fields", "rows_exact"]
    with open(os.path.join(HERE, "results", "summary.csv"), "w", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(["engine", "group"] + cols)
        for e, v in summary.items():
            for g, agg in v["tiers"].items():
                w.writerow([e, g] + [agg.get(c) for c in cols])
    print(json.dumps({e: {g: (v["tiers"].get(g) or {}).get("cer") for g in ("clean", "multilingual", "degraded", "complex")} for e, v in summary.items()}, indent=1))


if __name__ == "__main__":
    main()
