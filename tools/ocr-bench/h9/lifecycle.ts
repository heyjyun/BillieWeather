// H9 session lifecycle: (a) session creation cost, repeated; (b) keep sessions alive vs recreate per document;
// (c) does release() give memory back (RSS after create / run / release / gc, three cycles).
//   node --expose-gc build/lifecycle.mjs --backend node|wasm --config small|tiny [--threads 4] --files sample.json
// stdout: one JSON object.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { PpOcr, loadOrt, type ArmSpec } from "./pipeline";

const args = process.argv.slice(2);
const flag = (n: string, d?: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const spec: ArmSpec = { name: "lifecycle", backend: flag("backend", "node") as "node" | "wasm", config: flag("config", "small") as "small", threads: Number(flag("threads", "4")) };
const filesPath = resolve(flag("files")!);
const files = (JSON.parse(readFileSync(filesPath, "utf8")) as Array<{ id: string; kind: string; path: string }>).map((f) => ({ ...f, path: resolve(dirname(filesPath), f.path) }));
const docs = ["en-receipt-retail-1", "de-receipt-grocery", "en-screen-bank-light", "en-statement-columns"].map((id) => files.find((f) => f.id === id)!);
const bytes = docs.map((d) => new Uint8Array(readFileSync(d.path)));
const rss = () => Math.round(process.memoryUsage().rss / 1e5) / 10;
const gc = () => { (globalThis as { gc?: () => void }).gc?.(); };
const ort = await loadOrt(spec.backend);
const out: Record<string, unknown> = { spec, load_before: null as unknown, rss_at_start: rss() };

// (a) creation cost, 5 times in a row (first one includes first-use costs; the model files are in the OS cache after the first read)
const creates: Array<Record<string, number>> = [];
for (let i = 0; i < 5; i += 1) {
  const t = performance.now();
  const o = await PpOcr.create(spec, ort);
  creates.push({ ...Object.fromEntries(Object.entries(o.createMs).map(([k, v]) => [k, Math.round(v)])), total: Math.round(performance.now() - t) });
  await o.release();
}
out.create_ms = creates;

// (b) keep alive vs recreate: same 4 documents, 3 rounds each, alternating arms
const kept = await PpOcr.create(spec, ort);
for (let i = 0; i < bytes.length; i += 1) await kept.recognize(bytes[i]); // warm-up
const keep: Record<string, number[]> = {}; const recreate: Record<string, number[]> = {}; const firstRun: Record<string, number[]> = {}; const warmSame: Record<string, number[]> = {};
for (let round = 0; round < 3; round += 1) {
  for (const [i, d] of docs.entries()) {
    let t = performance.now(); await kept.recognize(bytes[i]); (keep[d.id] ??= []).push(performance.now() - t);
    t = performance.now(); const fresh = await PpOcr.create(spec, ort); const created = performance.now() - t;
    t = performance.now(); await fresh.recognize(bytes[i]); const first = performance.now() - t;
    (recreate[d.id] ??= []).push(created + first); (firstRun[d.id] ??= []).push(first);
    t = performance.now(); await fresh.recognize(bytes[i]); (warmSame[d.id] ??= []).push(performance.now() - t);
    await fresh.release();
  }
}
await kept.release();
const r1 = (a: Record<string, number[]>) => Object.fromEntries(Object.entries(a).map(([k, v]) => [k, v.map((x) => Math.round(x))]));
out.keep_alive_ms = r1(keep); out.recreate_create_plus_first_run_ms = r1(recreate); out.fresh_session_first_run_ms = r1(firstRun); out.fresh_session_second_run_ms = r1(warmSame);

// (c) memory around release(): 3 cycles of create -> run 4 documents -> release -> gc
gc(); const rssBase = rss(); const cycles: Array<Record<string, number>> = [];
for (let c = 0; c < 3; c += 1) {
  const o = await PpOcr.create(spec, ort); const afterCreate = rss();
  for (const b of bytes) await o.recognize(b);
  const afterRun = rss();
  await o.release(); const afterRelease = rss();
  gc(); await new Promise((r) => setTimeout(r, 300)); gc(); const afterGc = rss();
  cycles.push({ afterCreate, afterRun, afterRelease, afterGcAndWait: afterGc });
}
out.rss_mb = { before_cycles_after_gc: rssBase, cycles, peak_mb: Math.round(process.resourceUsage().maxRSS / 1000), gc_exposed: typeof (globalThis as { gc?: unknown }).gc === "function" };
process.stdout.write(`${JSON.stringify(out)}\n`);
