// Reads ../results/h9/*.json and writes ../results/h9/summary.json (+ prints compact tables). Pure post-processing: no measurement here.
//   node summarize.mjs
import { existsSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const OUT = resolve(dirname(fileURLToPath(import.meta.url)), "../results/h9");
const rd = (f) => (existsSync(join(OUT, f)) ? JSON.parse(readFileSync(join(OUT, f), "utf8")) : null);
const sample = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "sample.json"), "utf8"));
const kindOf = Object.fromEntries(sample.map((s) => [s.id, s.kind]));
const q = (a, p) => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y); const i = (s.length - 1) * p; const lo = Math.floor(i); return s[lo] + (s[Math.min(lo + 1, s.length - 1)] - s[lo]) * (i - lo); };
const med = (a) => q(a, 0.5);
const r = (x, d = 1) => (x == null ? null : Math.round(x * 10 ** d) / 10 ** d);
const dist = (a) => ({ n: a.length, median: r(med(a)), p90: r(q(a, 0.9)), min: r(Math.min(...a)), max: r(Math.max(...a)) });
const loadOf = (list) => ({ median_1min: r(med(list.map((x) => x[0]))), min_1min: Math.min(...list.map((x) => x[0])), max_1min: Math.max(...list.map((x) => x[0])) });

// ---- text equality against a reference text map {doc: [lines]}
function compareTexts(arm, ref) {
  let identicalDocs = 0, docs = 0, onlyArm = 0, onlyRef = 0, total = 0;
  const differing = [];
  for (const [doc, lines] of Object.entries(arm)) {
    if (doc === "__repeat_identical" || !ref[doc]) continue;
    docs += 1; total += ref[doc].length;
    const bag = new Map(); for (const l of ref[doc]) bag.set(l, (bag.get(l) ?? 0) + 1);
    let a = 0; for (const l of lines) { const c = bag.get(l) ?? 0; if (c > 0) bag.set(l, c - 1); else a += 1; }
    let b = 0; for (const v of bag.values()) b += v;
    if (a === 0 && b === 0 && lines.length === ref[doc].length) identicalDocs += 1; else differing.push({ doc, lines_only_in_arm: a, lines_only_in_reference: b });
    onlyArm += a; onlyRef += b;
  }
  return { documents: docs, identical_documents: identicalDocs, reference_lines: total, lines_only_in_arm: onlyArm, lines_only_in_reference: onlyRef, differing_documents: differing };
}

const summary = { machine: { chip: "Apple M6, 12 cores (2 Super + 4 Performance + 6 other), 16 GB, macOS 27.2.1", node: "24.15.0", onnxruntime_node: "1.31.1", onnxruntime_web: "1.31.1", scope: "macOS/Apple Silicon only; Windows, Linux, iOS, Android NOT verified" },
  sample: sample.map((s) => ({ id: s.id, kind: s.kind, bytes: s.bytes })) };

// ================= cold.json: process-per-arm, rotated rounds
const cold = rd("cold.json");
const coldExtra = rd("cold-extra.json");
if (cold && coldExtra) cold.results = [...cold.results, ...coldExtra.results];
if (cold) {
  const byArm = {};
  for (const run of cold.results) (byArm[run.arm.name] ??= []).push(run);
  const refTexts = {}; for (const f of readdirSync(join(OUT, "texts"))) if (!f.startsWith("sweep-") && f !== "product.json") refTexts[f.replace(".json", "")] = JSON.parse(readFileSync(join(OUT, "texts", f), "utf8"));
  summary.cold = {};
  for (const [name, runs] of Object.entries(byArm)) {
    const loads = runs.map((x) => x.events.find((e) => e.type === "load")).filter(Boolean);
    const docs = runs.flatMap((x) => x.events.filter((e) => e.type === "doc"));
    const warm = docs.filter((d) => d.pass === 1); const first = docs.filter((d) => d.pass === 0);
    const firstResult = runs.map((x) => x.events.find((e) => e.first_result_since_start_ms)?.first_result_since_start_ms).filter((v) => v != null);
    const stage = (k) => r(med(warm.map((d) => d.timing[k])));
    const perKind = Object.fromEntries(["receipt", "screenshot", "statement", "table"].map((k) => [k, dist(warm.filter((d) => kindOf[d.doc] === k).map((d) => d.ms))]));
    const roundMed = runs.map((x) => med(x.events.filter((e) => e.type === "doc" && e.pass === 1).map((d) => d.ms)));
    summary.cold[name] = {
      rounds: runs.length, failures: runs.filter((x) => x.status !== 0 || x.events.some((e) => e.type === "error")).length,
      session_create_ms: { det: r(med(loads.map((l) => l.create_ms.det)), 0), cls: r(med(loads.map((l) => l.create_ms.cls)), 0), rec: r(med(loads.map((l) => l.create_ms.rec)), 0), total: dist(loads.map((l) => l.total_ms)) },
      process_start_to_sessions_ready_ms: dist(loads.map((l) => l.since_start_ms)),
      cold_start_to_first_result_ms: dist(firstResult), first_document: sample[0].id,
      pass0_all_docs_ms: dist(first.map((d) => d.ms)),
      warm_all_docs_ms: dist(warm.map((d) => d.ms)), warm_per_round_median_ms: roundMed.map((v) => r(v)), warm_per_kind_ms: perKind,
      warm_stage_median_ms: { pre: stage("pre"), det: stage("det"), post: stage("post"), cls: stage("cls"), rec: stage("rec") },
      cpu_ms_per_wall_ms_median: r(med(warm.map((d) => d.cpu_ms / d.ms)), 2), cpu_ms_per_doc_median: r(med(warm.map((d) => d.cpu_ms)), 0),
      cpu_s_per_30_document_pass: r(warm.reduce((a, d) => a + d.cpu_ms, 0) / runs.length / 1000), wall_s_per_30_document_pass: r(warm.reduce((a, d) => a + d.ms, 0) / runs.length / 1000),
      max_rss_mb: dist(runs.map((x) => x.max_rss_mb)), peak_footprint_mb: dist(runs.map((x) => x.peak_footprint_mb)),
      run_max_ms: { det: r(Math.max(...warm.map((d) => d.run_max.det ?? 0))), rec: r(Math.max(...warm.map((d) => d.run_max.rec ?? 0))), cls: r(Math.max(...warm.map((d) => d.run_max.cls ?? 0))) },
      load_1min: loadOf(runs.flatMap((x) => [x.load_before, x.load_after])),
    };
  }
  // equality vs the WASM arm of the same model size; repeat determinism flag
  for (const [name, s] of Object.entries(summary.cold)) {
    const cfg = name.includes("tiny") ? "tiny" : "small"; const ref = refTexts[`wasm-${cfg}-t1`]; const t = refTexts[name];
    if (ref && t) s.text_vs_wasm_same_model = { ...compareTexts(t, ref), repeat_rounds_identical: t.__repeat_identical ?? null };
  }
  // paired speed ratios vs WASM (per-document medians over rounds)
  const docMed = (name) => { const m = {}; for (const run of byArm[name] ?? []) for (const e of run.events) if (e.type === "doc" && e.pass === 1) (m[e.doc] ??= []).push(e.ms); return Object.fromEntries(Object.entries(m).map(([k, v]) => [k, med(v)])); };
  for (const name of Object.keys(summary.cold)) {
    const w = docMed(`wasm-${name.includes("tiny") ? "tiny" : "small"}-t1`); const a = docMed(name);
    const ratios = Object.keys(a).filter((d) => w[d]).map((d) => a[d] / w[d]);
    summary.cold[name].ratio_vs_wasm_per_document_median = ratios.length ? { median: r(med(ratios), 3), min: r(Math.min(...ratios), 3), max: r(Math.max(...ratios), 3) } : null;
  }
}

// ================= sweeps (arms in one process, rotated per document, pass 0 discarded)
summary.sweeps = {};
const refSmall = existsSync(join(OUT, "texts", "wasm-small-t1.json")) ? JSON.parse(readFileSync(join(OUT, "texts", "wasm-small-t1.json"), "utf8")) : null;
const refTiny = existsSync(join(OUT, "texts", "wasm-tiny-t1.json")) ? JSON.parse(readFileSync(join(OUT, "texts", "wasm-tiny-t1.json"), "utf8")) : null;
for (const f of readdirSync(OUT).filter((x) => x.startsWith("sweep-"))) {
  const sw = rd(f); const texts = JSON.parse(readFileSync(join(OUT, "texts", f), "utf8"));
  const docs = sw.events.filter((e) => e.type === "doc" && e.pass >= 1);
  const arms = {}; const baseName = sw.spec.arms.find((a) => a.baseline)?.name ?? sw.spec.arms[0].name;
  for (const a of sw.spec.arms) {
    const d = docs.filter((x) => x.arm === a.name); if (!d.length) { arms[a.name] = { error: sw.events.filter((e) => e.type === "error" && e.arm === a.name).slice(0, 1) }; continue; }
    const ref = a.config === "tiny" ? refTiny : refSmall;
    const p0 = sw.events.filter((e) => e.type === "doc" && e.pass === 0 && e.arm === a.name);
    arms[a.name] = { spec: a, warm_ms: dist(d.map((x) => x.ms)), first_pass_ms_includes_first_seen_shapes: p0.length ? dist(p0.map((x) => x.ms)) : null, stage_median_ms: { det: r(med(d.map((x) => x.timing.det))), cls: r(med(d.map((x) => x.timing.cls))), rec: r(med(d.map((x) => x.timing.rec))) },
      cpu_ms_per_wall_ms_median: r(med(d.map((x) => x.cpu_ms / x.ms)), 2), cpu_ms_per_doc_median: r(med(d.map((x) => x.cpu_ms)), 0), run_calls_per_doc_median: med(d.map((x) => x.runs)),
      text_vs_wasm_same_model: ref && texts[a.name] ? compareTexts(texts[a.name], ref) : null };
  }
  const base = docs.filter((x) => x.arm === baseName);
  const bm = {}; for (const x of base) (bm[x.doc] ??= []).push(x.ms);
  for (const a of sw.spec.arms) {
    if (!arms[a.name]?.warm_ms) continue;
    const am = {}; for (const x of docs.filter((y) => y.arm === a.name)) (am[x.doc] ??= []).push(x.ms);
    const ratios = Object.keys(am).filter((k) => bm[k]).map((k) => med(am[k]) / med(bm[k]));
    arms[a.name].ratio_vs_sweep_baseline = { baseline: baseName, per_document_median: r(med(ratios), 3), min: r(Math.min(...ratios), 3), max: r(Math.max(...ratios), 3) };
    const ba = {}; for (const x of docs.filter((y) => y.arm === a.name)) (ba[x.pass] ??= []).push(x.ms);
  }
  summary.sweeps[sw.name] = { passes: sw.passes, discarded_pass: 0, wall_ms: sw.wall_ms, max_rss_mb_whole_process: sw.max_rss_mb, load_1min: loadOf([sw.load_before, sw.load_after]), baseline: baseName, arms };
}

// ================= product pipeline reference
const prod = rd("product.json");
if (prod) {
  const byArm = {}; for (const run of prod.results) (byArm[run.arm] ??= []).push(run);
  summary.product = {};
  const pt = existsSync(join(OUT, "texts", "product.json")) ? JSON.parse(readFileSync(join(OUT, "texts", "product.json"), "utf8")) : {};
  for (const [name, runs] of Object.entries(byArm)) {
    const pages = runs.flatMap((x) => x.events.filter((e) => e.type === "page")); const loads = runs.map((x) => x.events.find((e) => e.type === "load"));
    const first = pages.filter((p) => p.index === 0); const warm = pages.filter((p) => p.index > 0);
    summary.product[name] = { rounds: runs.length, failures: runs.filter((x) => x.status !== 0 || x.events.some((e) => e.type === "page" && e.failed)).length,
      cold_start_to_first_result_ms: dist(runs.map((x, i) => { const l = x.events.find((e) => e.type === "load"); const f = x.events.find((e) => e.type === "page"); return (l?.since_start_ms ?? 0) + (l?.ms.total ?? 0) + (f?.ms ?? 0); })),
      load_ms: dist(loads.map((l) => l.ms.total)), first_page_ms: dist(first.map((p) => p.ms)),
      warm_ms: dist(warm.map((p) => p.ms)), warm_stage_median_ms: Object.fromEntries([["det", "detect"], ["cls", "classify"], ["rec", "recognize"]].map(([k, s]) => [k, r(med(warm.map((p) => p.timing?.[s] ?? 0)))])),
      warm_per_kind_ms: Object.fromEntries(["receipt", "screenshot", "statement", "table"].map((k) => [k, dist(warm.filter((p) => kindOf[p.id] === k).map((p) => p.ms))])),
      max_rss_mb: dist(runs.map((x) => x.max_rss_mb)), load_1min: loadOf(runs.flatMap((x) => [x.load_before, x.load_after])) };
  }
  const docMed = (name) => { const m = {}; for (const run of byArm[name] ?? []) for (const e of run.events) if (e.type === "page" && e.index > 0) (m[e.id] ??= []).push(e.ms); return Object.fromEntries(Object.entries(m).map(([k, v]) => [k, med(v)])); };
  const w = docMed("product-wasm-t1");
  for (const name of Object.keys(summary.product)) {
    const a = docMed(name); const ratios = Object.keys(a).filter((d) => w[d]).map((d) => a[d] / w[d]);
    summary.product[name].ratio_vs_product_wasm = { per_document_median: r(med(ratios), 3), min: r(Math.min(...ratios), 3), max: r(Math.max(...ratios), 3) };
    if (pt[name] && pt["product-wasm-t1"]) summary.product[name].text_vs_product_wasm = compareTexts(pt[name], pt["product-wasm-t1"]);
  }
  // lab pipeline wasm vs product wasm (different pre/post-processing: informational)
  const lab = existsSync(join(OUT, "texts", "wasm-small-t1.json")) ? JSON.parse(readFileSync(join(OUT, "texts", "wasm-small-t1.json"), "utf8")) : null;
  if (lab && pt["product-wasm-t1"]) summary.product_vs_lab_pipeline = { note: "lab pipeline (runners/onnx.ts derived) on wasm vs the shipped product pipeline on wasm: different crop interpolation and size limits", ...compareTexts(lab, pt["product-wasm-t1"]) };
}

// Core ML placement counts from the saved native logs (first GetCapability line; first Node(s) placed pair after the baseline CPU session)
const logDir = join(OUT, "coreml-logs");
if (existsSync(logDir)) {
  summary.coreml_placement = {};
  for (const f of readdirSync(logDir).filter((x) => x.endsWith(".txt") && !x.startsWith("py."))) {
    const lines = readFileSync(join(logDir, f), "utf8").split("\n");
    const cap = lines.find((l) => l.includes("GetCapability, number of partitions"))?.replace(/^.*GetCapability, /, "") ?? null;
    const placed = lines.filter((l) => /Node\(s\) placed on \[/.test(l)).slice(0, 2).map((l) => l.replace(/^.*Node\(s\) placed on /, "").trim());
    summary.coreml_placement[f.replace(".txt", "")] = { capability: cap, placed_after_partitioning: placed };
  }
}
// memory: RSS after every document of a 210-document run (the 30-image sample 7 times), first 200 analysed
const mem = rd("memory.json");
if (mem) {
  summary.memory_200_documents = {};
  for (const run of mem.results) {
    const docs = run.events.filter((e) => e.type === "doc").slice(0, 200);
    const rss = docs.map((d) => d.rss_mb); const n = rss.length;
    const xs = rss.slice(30).map((_, i) => i + 31); const ys = rss.slice(30);
    const mx = xs.reduce((a, b) => a + b, 0) / xs.length, my = ys.reduce((a, b) => a + b, 0) / ys.length;
    const slope = xs.reduce((a, x, i) => a + (x - mx) * (ys[i] - my), 0) / xs.reduce((a, x) => a + (x - mx) ** 2, 0);
    const perPass = [1, 2, 3, 4, 5, 6].map((k) => { const seg = rss.slice((k - 1) * 30, k * 30); return { pass: k, rss_min: Math.min(...seg), rss_median: r(med(seg)), rss_max: Math.max(...seg) }; });
    summary.memory_200_documents[run.arm.name] = { documents: n, status: run.status, wall_ms: run.wall_ms, rss_after_doc_30: rss[29], rss_after_doc_100: rss[99], rss_after_doc_200: rss[n - 1], rss_min: Math.min(...rss), rss_max: Math.max(...rss),
      slope_mb_per_document_docs_31_to_200: r(slope, 3), per_pass: perPass, process_max_rss_mb: run.max_rss_mb, load_1min: loadOf([run.load_before, run.load_after]),
      warm_ms_median_pass_2_to_6: r(med(run.events.filter((e) => e.type === "doc" && e.pass >= 1 && e.pass <= 5).map((e) => e.ms))) };
  }
}
// Worker.terminate() mid-run: one process per delay; an empty result file plus "Napi::Error" on stderr = the process aborted
summary.worker_terminate_trials = readdirSync(OUT).filter((x) => /^cancel-worker-\d+\.json$/.test(x)).sort().map((f) => {
  const delay = Number(/(\d+)/.exec(f)[1]); const body = readFileSync(join(OUT, f), "utf8").trim(); const err = readFileSync(join(OUT, f.replace(".json", ".err")), "utf8");
  return { terminate_requested_ms_after_first_document_started: delay, process_aborted: body === "", stderr: err.trim().slice(0, 200) || null, result: body ? JSON.parse(body).worker_terminate.detail : null };
});
for (const f of readdirSync(OUT).filter((x) => /^(lifecycle|cancel)[-_].*\.json$/.test(x) && !/^cancel-worker-/.test(x) || ["coreml.json", "coreml_py.json", "opt-graph-nodes.json"].includes(x))) { const d = rd(f); if (d) (summary.misc ??= {})[f.replace(".json", "")] = d; }
writeFileSync(join(OUT, "summary.json"), JSON.stringify(summary, null, 1));
console.log("wrote summary.json");
