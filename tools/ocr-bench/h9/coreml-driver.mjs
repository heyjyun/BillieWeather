// Core ML EP probe in onnxruntime-node 1.31.1 (and, if available, the bench's Python onnxruntime 1.32.0).
//   node coreml-driver.mjs <dumpdir>   (dumpdir produced by build/dump.mjs)
// Raw output: ../results/h9/coreml.json, native logs (filtered): ../results/h9/coreml-logs/*.txt
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const H9 = dirname(fileURLToPath(import.meta.url));
const OUT = resolve(H9, "../results/h9"); mkdirSync(join(OUT, "coreml-logs"), { recursive: true });
const MODELS = resolve(H9, "../models");
const dump = resolve(process.argv[2]);
const load = () => spawnSync("uptime").stdout.toString().trim().replace(/^.*load averages?: /, "");
const models = [["det-small", "PP-OCRv6_det_small.onnx", "det"], ["cls", "ch_ppocr_mobile_v2.0_cls_mobile.onnx", "cls"], ["rec-small", "PP-OCRv6_rec_small.onnx", "rec"], ["det-tiny", "PP-OCRv6_det_tiny.onnx", "det"], ["rec-tiny", "PP-OCRv6_rec_tiny.onnx", "rec"]];
const eps = [
  ["coreml-default", ["coreml"]],
  ["coreml-mlprogram", [{ name: "coreml", coreMlFlags: 0x010 }]],
  ["coreml-mlprogram-static", [{ name: "coreml", coreMlFlags: 0x010 | 0x008 }]],
  ["coreml-mlprogram-cpu-gpu", [{ name: "coreml", coreMlFlags: 0x010 | 0x020 }]],
];
const only = process.argv[3]?.split(",");
const results = [];
for (const [mname, file, stage] of models) {
  if (only && !only.includes(mname)) continue;
  for (const [ename, ep] of eps) {
    const before = load();
    const r = spawnSync(process.execPath, [join(H9, "coreml-session.mjs"), join(MODELS, file), JSON.stringify(ep), dump, stage, "--verbose"], { encoding: "utf8", maxBuffer: 1 << 28, timeout: 900000 });
    let json; try { json = JSON.parse(r.stdout.trim().split("\n").pop()); } catch { json = { error: "no JSON: " + (r.stdout + r.stderr).slice(-400), status: r.status, signal: r.signal }; }
    const lines = r.stderr.split("\n").filter((l) => /CoreML|coreml|partition|Node placements|nodes in the graph|placed on|Fallback|fall back|Dynamic|dynamic|not supported|unsupported/i.test(l));
    const summary = lines.filter((l) => /number of partitions|number of nodes|Number of nodes|placed on|Node placements/i.test(l)).slice(0, 12);
    writeFileSync(join(OUT, "coreml-logs", `${mname}.${ename}.txt`), lines.slice(0, 400).join("\n"));
    results.push({ model: mname, ep: ename, load_before: before, load_after: load(), status: r.status, signal: r.signal, log_summary: summary.map((l) => l.replace(/^.*\] /, "").slice(0, 260)), log_lines_total: lines.length, ...json });
    console.error(`${mname} ${ename}: ${json.error ? "ERROR " + json.error.slice(0, 120) : `create ${json.create_first_ms}/${json.create_second_ms} ms`}`);
    writeFileSync(join(OUT, "coreml.json"), JSON.stringify({ onnxruntime_node: "1.31.1", results }, null, 1));
  }
}
