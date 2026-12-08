// H9 in-process benchmark worker. Loads one or more "arms" (runtime + session options + batch size), then runs the
// sample for several passes. With several arms the arm order rotates per document, so machine load hits all arms alike.
//   node build/bench.mjs --arms '<json array of ArmSpec>' --files sample.json [--passes 3] [--texts] [--drain]
// stdout: JSON lines {type:"load"|"doc"|"done"|"error", ...}. Times in ms; since_start_ms is relative to process start.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { PpOcr, loadOrt, type ArmSpec } from "./pipeline";

const args = process.argv.slice(2);
const flag = (n: string, d?: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const has = (n: string) => args.includes(`--${n}`);
const specs = JSON.parse(flag("arms")!) as ArmSpec[];
const filesPath = resolve(flag("files")!);
const files = (JSON.parse(readFileSync(filesPath, "utf8")) as Array<{ id: string; path: string }>).map((f) => ({ ...f, path: resolve(dirname(filesPath), f.path) }));
const passes = Number(flag("passes", "1"));
const withTexts = has("texts");
const emit = (v: unknown) => process.stdout.write(`${JSON.stringify(v)}\n`);
const mb = (b: number) => Math.round(b / 1e5) / 10;
const cpuMs = (d: NodeJS.CpuUsage) => Math.round((d.user + d.system) / 1000);
const peak = () => Math.round(process.resourceUsage().maxRSS / 1000); // libuv: KB on all platforms -> MB (approx)

const ortCache: Record<string, any> = {};
const arms: Array<{ spec: ArmSpec; ocr: PpOcr }> = [];
for (const spec of specs) {
  const t = performance.now();
  try {
    ortCache[spec.backend] ??= await loadOrt(spec.backend);
    const ocr = await PpOcr.create(spec, ortCache[spec.backend]);
    arms.push({ spec, ocr });
    emit({ type: "load", arm: spec.name, create_ms: Object.fromEntries(Object.entries(ocr.createMs).map(([k, v]) => [k, Math.round(v)])), total_ms: Math.round(performance.now() - t), since_start_ms: Math.round(performance.now()), rss_mb: mb(process.memoryUsage().rss), rss_peak_mb: peak() });
  } catch (e) {
    emit({ type: "error", arm: spec.name, stage: "create", message: String((e as Error).stack ?? e).slice(0, 600) });
  }
}
let first = true;
const bytesCache = new Map<string, Uint8Array>();
for (let pass = 0; pass < passes; pass += 1) {
  for (const [d, f] of files.entries()) {
    let bytes = bytesCache.get(f.path);
    if (!bytes) { bytes = new Uint8Array(readFileSync(f.path)); bytesCache.set(f.path, bytes); }
    for (let k = 0; k < arms.length; k += 1) {
      const { spec, ocr } = arms[(k + d + pass) % arms.length];
      const c0 = process.cpuUsage(); const s0 = performance.now();
      try {
        const r = await ocr.recognize(bytes);
        const ms = performance.now() - s0;
        const runMax: Record<string, number> = {};
        for (const [st, t] of ocr.runs) runMax[st] = Math.max(runMax[st] ?? 0, t);
        emit({ type: "doc", arm: spec.name, pass, doc: f.id, ms: Math.round(ms * 10) / 10, cpu_ms: cpuMs(process.cpuUsage(c0)), timing: Object.fromEntries(Object.entries(r.timing).map(([a, b]) => [a, Math.round(b * 10) / 10])),
          runs: ocr.runs.length, run_max: Object.fromEntries(Object.entries(runMax).map(([a, b]) => [a, Math.round(b * 10) / 10])), lines: r.lines.length, rss_mb: mb(process.memoryUsage().rss), rss_peak_mb: peak(),
          ...(first ? { first_result_since_start_ms: Math.round(performance.now()) } : {}), ...(withTexts ? { texts: r.lines.map((l) => l.text) } : {}) });
        first = false;
      } catch (e) {
        emit({ type: "error", arm: spec.name, pass, doc: f.id, stage: "run", message: String((e as Error).stack ?? e).slice(0, 600) });
      }
    }
  }
}
emit({ type: "done", rss_peak_mb: peak(), cpu_ms: cpuMs(process.cpuUsage()), uptime_ms: Math.round(performance.now()) });
if (has("drain")) for (const a of arms) await a.ocr.release();
