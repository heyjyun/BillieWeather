// Exports real model input tensors from the pipeline (CPU, small config) for the Core ML probe (coreml-session.mjs, coreml_py.py).
//   node build/dump.mjs --files sample.json --out <dir> [--config small]
// Files: <stage>-<doc>-<n>.f32 (raw float32) and index.json {file, stage, dims, doc}. Scratch data, not kept in the repo.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { PpOcr } from "./pipeline";

const args = process.argv.slice(2);
const flag = (n: string, d?: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const filesPath = resolve(flag("files")!);
const files = (JSON.parse(readFileSync(filesPath, "utf8")) as Array<{ id: string; path: string }>).map((f) => ({ ...f, path: resolve(dirname(filesPath), f.path) }));
const out = resolve(flag("out")!); mkdirSync(out, { recursive: true });
const ocr = await PpOcr.create({ name: "dump", backend: "node", config: (flag("config", "small") as "small"), threads: 4 });
const index: Array<{ file: string; stage: string; dims: number[]; doc: string }> = [];
let doc = ""; const seen: Record<string, number> = {};
ocr.tap = (stage, data, dims) => {
  const key = `${doc}:${stage}`; seen[key] = (seen[key] ?? 0) + 1;
  const keep = stage === "det" || (stage === "cls" && seen[key] === 1) || (stage === "rec" && seen[key] <= 3);
  if (!keep) return;
  const file = `${stage}-${doc}-${seen[key]}.f32`;
  writeFileSync(join(out, file), Buffer.from(data.buffer, data.byteOffset, data.byteLength));
  index.push({ file, stage, dims: [...dims], doc });
};
for (const id of ["en-receipt-retail-1", "en-screen-bank-light", "en-statement-columns"]) {
  doc = id; await ocr.recognize(new Uint8Array(readFileSync(files.find((f) => f.id === id)!.path)));
}
writeFileSync(join(out, "index.json"), JSON.stringify(index, null, 1));
console.log(`${index.length} tensors -> ${out}`);
