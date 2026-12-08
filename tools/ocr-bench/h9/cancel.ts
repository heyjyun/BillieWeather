// H9 cancellation. What can interrupt an in-flight session.run in onnxruntime-node 1.31.1, and how long does control take to return?
//   node build/cancel.mjs --files sample.json [--trials 15] [--config small] [--threads 4]
// Parts: (1) RunOptions.terminate in the node binding; (2) cooperative cancellation (flag checked between stages and between
// recognition batches), delay from "cancel requested" to "recognize() returned"; (3) worker_threads Worker.terminate() in the middle
// of a run; (4) killing a child process. stdout: one JSON object.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMainThread, parentPort, workerData, Worker } from "node:worker_threads";
import { Cancelled, PpOcr, loadOrt, type ArmSpec, type Cancel } from "./pipeline";

const here = fileURLToPath(import.meta.url);
const args = process.argv.slice(2);
const flag = (n: string, d?: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pct = (a: number[], p: number) => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : null; };
const stats = (a: number[]) => ({ n: a.length, median: pct(a, 0.5), p90: pct(a, 0.9), max: a.length ? Math.max(...a) : null, min: a.length ? Math.min(...a) : null });
const r1 = (x: number | null) => (x == null ? null : Math.round(x * 10) / 10);
const rs = (o: ReturnType<typeof stats>) => ({ n: o.n, median: r1(o.median), p90: r1(o.p90), max: r1(o.max), min: r1(o.min) });

if (!isMainThread) {
  // worker side: load, then recognize one big document in a loop until terminated
  const { spec, path } = workerData as { spec: ArmSpec; path: string };
  const ocr = await PpOcr.create(spec);
  const bytes = new Uint8Array(readFileSync(path));
  parentPort!.postMessage({ type: "ready" });
  for (;;) { parentPort!.postMessage({ type: "doc-start", t: performance.timeOrigin + performance.now() }); await ocr.recognize(bytes); }
}

const filesPath = resolve(flag("files")!);
const files = (JSON.parse(readFileSync(filesPath, "utf8")) as Array<{ id: string; kind: string; path: string }>).map((f) => ({ ...f, path: resolve(dirname(filesPath), f.path) }));
const get = (id: string) => files.find((f) => f.id === id)!;
const threads = Number(flag("threads", "4"));
const config = flag("config", "small") as "small" | "tiny";
const trials = Number(flag("trials", "15"));
const spec: ArmSpec = { name: "cancel", backend: "node", config, threads };
const big = get("en-statement-columns"); const mid = get("en-screen-bank-light"); const rec = get("en-receipt-retail-1");
const parts = (flag("parts", "terminate,cooperative,worker,sigkill")!).split(",");
const out: Record<string, unknown> = { spec, trials, parts };

const ort = await loadOrt("node");
const ocr = await PpOcr.create(spec, ort);
const bigBytes = new Uint8Array(readFileSync(big.path));
await ocr.recognize(bigBytes); // warm-up

// ---- (1) RunOptions.terminate in the node binding
if (parts.includes("terminate")) {
  const det = (ocr as unknown as { det: { run: (f: unknown, o?: unknown) => Promise<unknown>; inputNames: string[] } }).det;
  const x = new Float32Array(3 * 1024 * 1024); const feed = () => ({ [det.inputNames[0]]: new ort.Tensor("float32", x, [1, 3, 1024, 1024]) });
  const timeRun = async (opts?: unknown, after?: number, mutate?: (o: any) => void) => {
    const t = performance.now(); let err = "";
    const o = opts as any;
    const p = det.run(feed(), o).catch((e: Error) => { err = String(e.message).slice(0, 120); });
    if (after !== undefined) { await sleep(after); mutate?.(o); }
    await p; return { ms: Math.round(performance.now() - t), error: err || null };
  };
  const base: number[] = []; for (let i = 0; i < 5; i += 1) base.push((await timeRun()).ms);
  const preSet: unknown[] = []; for (let i = 0; i < 5; i += 1) preSet.push(await timeRun({ terminate: true }));
  const mutated: unknown[] = []; for (let i = 0; i < 5; i += 1) mutated.push(await timeRun({ terminate: false }, 15, (o) => { o.terminate = true; }));
  out.terminate_option = { note: "det.run on a 1x3x1024x1024 input; baseline = no options", baseline_ms: base, preset_terminate_true: preSet, terminate_set_15ms_after_start_by_mutating_the_options_object: mutated,
    typings_say: "RunOptions.terminate: 'available only in WebAssembly backend' (onnxruntime-common 1.31.1 inference-session.d.ts)" };
}

// ---- (2) cooperative cancellation: request at a random moment, measure until recognize() throws Cancelled or returns
for (const [label, f] of (parts.includes("cooperative") ? [["receipt", rec], ["screenshot", mid], ["statement", big]] as const : [])) {
  const bytes = new Uint8Array(readFileSync(f.path));
  const t0 = performance.now(); await ocr.recognize(bytes); const full = performance.now() - t0;
  const delays: number[] = []; const delaysPlanned: number[] = []; let completedBeforeCancel = 0; const where: Record<string, number> = {};
  for (let i = 0; i < trials; i += 1) {
    const c: Cancel = { aborted: false };
    const at = (i + 0.5) / trials * full; // spread the request evenly over the document
    let reqAt = 0;
    const timer = setTimeout(() => { c.aborted = true; reqAt = performance.now(); }, at);
    // setTimeout cannot fire while a synchronous pre/post-processing step blocks the event loop: this is part of the real behaviour of cooperative cancellation in one thread, so it is measured as it is
    const started = performance.now();
    let cancelled = false;
    try { await ocr.recognize(bytes, c); } catch (e) { if (!(e instanceof Cancelled)) throw e; cancelled = true; }
    const ended = performance.now(); clearTimeout(timer);
    if (cancelled && reqAt) { delays.push(ended - reqAt); delaysPlanned.push(ended - (started + at)); const stage = ocr.runs.length ? ocr.runs[ocr.runs.length - 1][0] : "pre-det"; where[stage] = (where[stage] ?? 0) + 1; } else completedBeforeCancel += 1;
    void started;
  }
  const runMax: Record<string, number> = {};
  for (const [st, t] of ocr.runs) runMax[st] = Math.max(runMax[st] ?? 0, t);
  out[`cooperative_${label}`] = { doc: f.id, full_ms: Math.round(full), cancel_to_return_ms_from_timer_firing: rs(stats(delays)), cancel_to_return_ms_from_planned_request_time: rs(stats(delaysPlanned)), cancelled: delays.length, finished_before_the_request_took_effect: completedBeforeCancel, last_stage_before_cancel: where };
}

// ---- (3) Worker.terminate() in the middle of a native run
if (parts.includes("worker")) {
  const results: number[] = []; const cpuAfter: number[] = []; const detail: unknown[] = [];
  const fixed = flag("delay");
  for (let i = 0; i < (fixed ? 1 : Math.min(trials, 10)); i += 1) {
    const w = new Worker(here, { workerData: { spec, path: big.path } });
    await new Promise<void>((res, rej) => { w.on("message", (m) => { if (m.type === "ready") res(); }); w.on("error", rej); });
    // wait for the first doc to start, then terminate somewhere inside it
    await new Promise<void>((res) => { const h = (m: { type: string }) => { if (m.type === "doc-start") { w.off("message", h); res(); } }; w.on("message", h); });
    await sleep(fixed ? Number(fixed) : 100 + (i * 400) / 10);
    const c0 = process.cpuUsage(); const t = performance.now();
    await w.terminate();
    const ms = performance.now() - t; results.push(ms);
    await sleep(500); const d = process.cpuUsage(c0); cpuAfter.push((d.user + d.system) / 1000);
    detail.push({ terminate_ms: Math.round(ms), cpu_ms_in_following_500ms: Math.round((d.user + d.system) / 1000) });
  }
  out.worker_terminate = { terminate_resolves_ms: rs(stats(results)), cpu_ms_in_the_500ms_after: rs(stats(cpuAfter)), detail };
}

// ---- (4) child process killed with SIGKILL while running
if (parts.includes("sigkill")) {
  const ms: number[] = [];
  for (let i = 0; i < 5; i += 1) {
    const child = spawn(process.execPath, [join(dirname(here), "bench.mjs"), "--arms", JSON.stringify([spec]), "--files", filesPath, "--passes", "3"], { stdio: ["ignore", "pipe", "ignore"] });
    await new Promise<void>((res) => { let n = 0; child.stdout.on("data", (b: Buffer) => { n += b.toString().split("\n").filter((l) => l.includes('"type":"doc"')).length; if (n >= 2) res(); }); });
    const exited = new Promise<void>((r) => child.on("exit", () => r()));
    const t = performance.now(); child.kill("SIGKILL"); await exited; ms.push(performance.now() - t);
  }
  out.child_sigkill_to_exit_ms = rs(stats(ms));
}
out.longest_single_run_ms_note = "see cooperative_* last runs and cold.json run_max for the per-stage maximum of a single session.run";
await ocr.release();
process.stdout.write(`${JSON.stringify(out)}\n`);
process.exit(0);
