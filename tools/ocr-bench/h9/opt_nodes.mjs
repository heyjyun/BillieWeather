// Does graphOptimizationLevel change the graph? Writes the optimized recognition model at each level to a temp dir and counts its nodes (needs the bench
// Python env for `onnx`).   node opt_nodes.mjs > ../results/h9/opt-graph-nodes.json
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const H9 = dirname(fileURLToPath(import.meta.url)); const LAB = resolve(H9, "..");
const ort = createRequire(join(LAB, "package.json"))("onnxruntime-node");
const dir = mkdtempSync(join(tmpdir(), "h9-opt-"));
const res = { onnxruntime_node: "1.31.1", model: "PP-OCRv6_rec_small.onnx", levels: {} };
for (const model of ["PP-OCRv6_rec_small", "PP-OCRv6_det_small"]) for (const l of ["disabled", "basic", "extended", "all"]) {
  const f = join(dir, `${model}-${l}.onnx`);
  const s = await ort.InferenceSession.create(new Uint8Array(readFileSync(join(LAB, "models", `${model}.onnx`))), { executionProviders: ["cpu"], graphOptimizationLevel: l, optimizedModelFilePath: f, logSeverityLevel: 3 });
  await s.release();
  const nodes = Number(execFileSync(join(LAB, ".venv/bin/python"), ["-I", "-c", `import onnx,sys;print(len(onnx.load(sys.argv[1]).graph.node))`, f]).toString());
  (res.levels[model] ??= {})[l] = { nodes, bytes: statSync(f).size };
}
console.log(JSON.stringify(res, null, 1));
