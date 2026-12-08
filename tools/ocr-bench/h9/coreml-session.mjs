// One model, one execution-provider configuration, in a fresh process (so native logs can be captured per configuration).
//   node coreml-session.mjs <model.onnx> '<providers json>' <dumpdir> <stage det|cls|rec> [--verbose]
// Prints one JSON object: create times (first / second), per-input first-run and warm timings, difference to a CPU session on the same input.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
const require = createRequire(import.meta.url);
const ort = require("onnxruntime-node");
const [model, providers, dir, stage] = process.argv.slice(2);
const verbose = process.argv.includes("--verbose");
if (verbose) ort.env.logLevel = "verbose";
const index = JSON.parse(readFileSync(join(dir, "index.json"), "utf8")).filter((e) => e.stage === stage);
const bytes = new Uint8Array(readFileSync(model));
const base = (ep) => ({ executionProviders: ep, graphOptimizationLevel: "all", intraOpNumThreads: 4, ...(verbose ? { logSeverityLevel: 0, logVerbosityLevel: 1 } : {}) });
const res = { model, providers: JSON.parse(providers), stage };
const ms = (f) => { const t = performance.now(); return Promise.resolve(f()).then((v) => [v, performance.now() - t]); };
try {
  const [cpu] = await ms(() => ort.InferenceSession.create(bytes, base(["cpu"])));
  const [s1, c1] = await ms(() => ort.InferenceSession.create(bytes, base(JSON.parse(providers))));
  res.create_first_ms = Math.round(c1);
  const [s2, c2] = await ms(() => ort.InferenceSession.create(bytes, base(JSON.parse(providers))));
  res.create_second_ms = Math.round(c2); await s2.release();
  res.inputs = [];
  for (const e of index) {
    const data = new Float32Array(readFileSync(join(dir, e.file)).buffer.slice(0));
    const feed = (s) => ({ [s.inputNames[0]]: new ort.Tensor("float32", data, e.dims) });
    const ref = await cpu.run(feed(cpu)); const r = ref[cpu.outputNames[0]];
    const [o1, t1] = await ms(() => s1.run(feed(s1)));
    const warm = []; for (let i = 0; i < 7; i += 1) { const [, t] = await ms(() => s1.run(feed(s1))); warm.push(t); }
    const cw = []; for (let i = 0; i < 7; i += 1) { const [, t] = await ms(() => cpu.run(feed(cpu))); cw.push(t); }
    warm.sort((a, b) => a - b); cw.sort((a, b) => a - b);
    const o = o1[s1.outputNames[0]];
    let maxAbs = 0, sumAbs = 0; for (let i = 0; i < r.data.length; i += 1) { const d = Math.abs(r.data[i] - o.data[i]); if (d > maxAbs) maxAbs = d; sumAbs += d; }
    const item = { doc: e.doc, dims: e.dims, out_dims: [...o.dims], first_run_ms: Math.round(t1 * 10) / 10, warm_median_ms: Math.round(warm[3] * 10) / 10, cpu_t4_median_ms: Math.round(cw[3] * 10) / 10, max_abs_diff: maxAbs, mean_abs_diff: sumAbs / r.data.length };
    if (stage === "rec") { // greedy CTC argmax per time step: how many steps differ from CPU
      const [, T, C] = r.dims; const B = r.dims[0]; let diffSteps = 0;
      for (let b = 0; b < B; b += 1) for (let t = 0; t < T; t += 1) { let a = 0, ba = -1, c = 0, bc = -1; const base0 = (b * T + t) * C; for (let k = 0; k < C; k += 1) { if (r.data[base0 + k] > ba) { ba = r.data[base0 + k]; a = k; } if (o.data[base0 + k] > bc) { bc = o.data[base0 + k]; c = k; } } if (a !== c) diffSteps += 1; }
      item.argmax_steps_differing = diffSteps; item.argmax_steps_total = B * T;
    }
    res.inputs.push(item);
  }
  await s1.release(); await cpu.release();
} catch (error) { res.error = String(error.stack ?? error).slice(0, 700); }
console.log(JSON.stringify(res));
