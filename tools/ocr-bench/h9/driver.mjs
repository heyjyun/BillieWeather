// H9 driver. Runs build/bench.mjs processes and stores raw JSON in ../results/h9/.
//   node driver.mjs cold   [--rounds 5]       one fresh process per arm and round, arms rotated; 2 passes each (cold, warm); /usr/bin/time -l for peak RSS
//   node driver.mjs sweep  <name> [--passes 6] several arms in ONE process, arm order rotated per document; pass 0 is discarded as warm-up
//   node driver.mjs memory                    200 repeated documents in one process per arm, RSS after every document
// Every measurement records `uptime` (load averages) before and after.
import { spawnSync, spawn } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync, openSync, closeSync, unlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const H9 = dirname(fileURLToPath(import.meta.url));
const OUT = resolve(H9, "../results/h9");
mkdirSync(join(OUT, "texts"), { recursive: true });
const NODE = process.execPath;
const SAMPLE = join(H9, "sample.json");
const argv = process.argv.slice(2);
const mode = argv[0];
const opt = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d; };
const load = () => spawnSync("uptime").stdout.toString().trim().replace(/^.*load averages?: /, "").split(/[ ,]+/).slice(0, 3).map(Number);

function runProcess(arms, extra = [], files = SAMPLE) {
  const before = load(); const t = performance.now();
  // stdout goes to a live file (so a long run can be watched with tail -f) and is read back afterwards
  const live = join(OUT, `.live-${process.pid}.jsonl`); const fd = openSync(live, "w");
  const r = spawnSync("/usr/bin/time", ["-l", NODE, join(H9, "build/bench.mjs"), "--arms", JSON.stringify(arms), "--files", files, ...extra], { maxBuffer: 1 << 30, encoding: "utf8", stdio: ["ignore", fd, "pipe"] });
  closeSync(fd); r.stdout = readFileSync(live, "utf8"); unlinkSync(live);
  const wall = performance.now() - t;
  const rss = /(\d+)\s+maximum resident set size/.exec(r.stderr)?.[1];
  const foot = /(\d+)\s+peak memory footprint/.exec(r.stderr)?.[1];
  const events = r.stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l));
  return { events, wall_ms: Math.round(wall), max_rss_mb: rss ? Math.round(Number(rss) / 1e6) : null, peak_footprint_mb: foot ? Math.round(Number(foot) / 1e6) : null,
    load_before: before, load_after: load(), status: r.status, stderr_tail: r.status ? r.stderr.slice(-500) : undefined };
}

const SMALL = (n, o) => ({ name: n, backend: "node", config: "small", ...o });
const TINY = (n, o) => ({ name: n, backend: "node", config: "tiny", ...o });
export const COLD_ARMS = [
  { name: "wasm-small-t1", backend: "wasm", config: "small" }, { name: "wasm-tiny-t1", backend: "wasm", config: "tiny" },
  ...[1, 2, 4, 8].map((t) => SMALL(`node-small-t${t}`, { threads: t })), ...[1, 2, 4, 8].map((t) => TINY(`node-tiny-t${t}`, { threads: t })),
];

// Extra arms, run with `cold --arms <names> --out <file>` (kept out of the default list)
export const EXTRA_ARMS = [
  SMALL("node-small-t4-noarena", { threads: 4, arena: false, memPattern: false }), SMALL("node-small-t1-noarena", { threads: 1, arena: false, memPattern: false }),
  SMALL("node-small-t4-coreml", { threads: 4, ep: ["coreml"] }),
];
const ALL_ARMS = [...COLD_ARMS, ...EXTRA_ARMS];
if (mode === "cold") {
  const rounds = Number(opt("rounds", "5"));
  const only = opt("arms"); // optional comma list
  const arms = only ? ALL_ARMS.filter((a) => only.split(",").includes(a.name)) : COLD_ARMS;
  const outFile = opt("out", "cold.json");
  const results = [];
  const texts = {};
  for (let r = 0; r < rounds; r += 1) {
    for (let k = 0; k < arms.length; k += 1) {
      const arm = arms[(k + r * 3) % arms.length]; // rotating start so no arm is always first/last or adjacent to the same neighbour
      const p = runProcess([arm], ["--passes", "2", "--texts"]);
      const docs = p.events.filter((e) => e.type === "doc");
      const t = {};
      for (const d of docs) if (d.pass === 1) t[d.doc] = d.texts;
      const key = arm.name;
      if (!texts[key]) texts[key] = t; else texts[key].__repeat_identical = (texts[key].__repeat_identical ?? true) && JSON.stringify(Object.fromEntries(Object.entries(texts[key]).filter(([k2]) => k2 !== "__repeat_identical"))) === JSON.stringify(t);
      for (const d of p.events) delete d.texts;
      results.push({ round: r, arm, ...p });
      console.error(`round ${r} ${arm.name}: wall ${p.wall_ms} ms, rss ${p.max_rss_mb} MB, load ${p.load_before[0]}`);
      writeFileSync(join(OUT, outFile), JSON.stringify({ sample: SAMPLE, rounds, results }));
    }
  }
  for (const [k, v] of Object.entries(texts)) writeFileSync(join(OUT, "texts", `${k}.json`), JSON.stringify(v));
} else if (mode === "sweep") {
  const name = argv[1];
  const spec = JSON.parse(readFileSync(join(H9, "sweeps", `${name}.json`), "utf8"));
  const passes = Number(opt("passes", "6"));
  const p = runProcess(spec.arms, ["--passes", String(passes), "--texts"]);
  const texts = {};
  for (const d of p.events) if (d.type === "doc") { (texts[d.arm] ??= {})[d.doc] = d.texts; delete d.texts; }
  writeFileSync(join(OUT, `sweep-${name}.json`), JSON.stringify({ name, spec, passes, ...p }));
  writeFileSync(join(OUT, "texts", `sweep-${name}.json`), JSON.stringify(texts));
  console.error(`sweep ${name}: wall ${p.wall_ms} ms status ${p.status} load ${p.load_before} -> ${p.load_after}`);
} else if (mode === "memory") {
  // 200 documents in one process = the 30-image sample repeated, 7 passes of 30 = 210, cut at 200 by the analysis
  const only = opt("arms", "node-small-t4,wasm-small-t1").split(",");
  const results = [];
  for (const name of only) {
    const arm = ALL_ARMS.find((a) => a.name === name) ?? JSON.parse(name);
    const p = runProcess([arm], ["--passes", "7"]);
    for (const d of p.events) delete d.texts;
    results.push({ arm, ...p });
    console.error(`memory ${name}: peak ${p.max_rss_mb} MB wall ${p.wall_ms}`);
    writeFileSync(join(OUT, "memory.json"), JSON.stringify({ results }));
  }
} else if (mode === "product") {
  // The SHIPPED product Worker handler (clients/universal/src/services/ocr/onnx, bundled by build.sh into build/perf-runner.mjs): wasm 1 thread vs native CPU
  // (OCR_PERF_BACKEND=node, the lab switch Stage F used). One fresh process per arm and round, arms rotated, one pass over the sample (page 0 = first page after load).
  const rounds = Number(opt("rounds", "5"));
  const sample = JSON.parse(readFileSync(SAMPLE, "utf8"));
  const jobsPath = join(OUT, "product-jobs.json");
  writeFileSync(jobsPath, JSON.stringify(sample.map((s) => ({ id: s.id, files: [resolve(H9, s.path)] }))));
  const arms = [{ name: "product-wasm-t1", env: {} }, { name: "product-node-t1", env: { OCR_PERF_BACKEND: "node", OCR_PERF_THREADS: "1" } }, { name: "product-node-t3", env: { OCR_PERF_BACKEND: "node", OCR_PERF_THREADS: "3" } }];
  const results = []; const texts = {};
  for (let r = 0; r < rounds; r += 1) for (let k = 0; k < arms.length; k += 1) {
    const arm = arms[(k + r) % arms.length];
    const before = load(); const t = performance.now();
    const p = spawnSync("/usr/bin/time", ["-l", NODE, join(H9, "build/perf-runner.mjs"), jobsPath], { maxBuffer: 1 << 30, encoding: "utf8", env: { ...process.env, ...arm.env, OCR_PERF_TEXTS: "1" } });
    const wall = performance.now() - t;
    const events = p.stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l));
    if (!events.some((e) => e.type === "page")) { console.error("product run produced no pages:", p.stdout.slice(0, 300), p.stderr.slice(-300)); process.exit(3); }
    if (r === 0) { texts[arm.name] = {}; for (const e of events) if (e.type === "page") texts[arm.name][e.id] = e.texts; }
    for (const e of events) delete e.texts;
    const rss = /(\d+)\s+maximum resident set size/.exec(p.stderr)?.[1];
    results.push({ round: r, arm: arm.name, wall_ms: Math.round(wall), max_rss_mb: rss ? Math.round(Number(rss) / 1e6) : null, load_before: before, load_after: load(), status: p.status, events });
    console.error(`product round ${r} ${arm.name}: wall ${Math.round(wall)} ms rss ${rss ? Math.round(Number(rss) / 1e6) : "?"} load ${before[0]}`);
    writeFileSync(join(OUT, "product.json"), JSON.stringify({ rounds, results }));
  }
  writeFileSync(join(OUT, "texts", "product.json"), JSON.stringify(texts));
} else { console.error("modes: cold | sweep <name> | memory | product"); process.exit(1); }
