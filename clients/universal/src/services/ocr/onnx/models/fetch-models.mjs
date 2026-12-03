#!/usr/bin/env node
// Puts the PP-OCRv6 small model files where the build expects them (clients/universal/ocr-models/,
// gitignored) and verifies every byte against models.lock.json. Model weights are not in the
// repository.
//
//   node src/services/ocr/onnx/models/fetch-models.mjs            fetch what is missing, verify everything
//   node src/services/ocr/onnx/models/fetch-models.mjs --check    verify only; never copies or downloads
//   node src/services/ocr/onnx/models/fetch-models.mjs --offline  cache and local copies only; never downloads
//   ... --out <dir>                                               another target directory (tests)
//
// Sources, in order, for each file: (1) ocr-models/ already holds it with the right hash; (2) the
// persistent cache $BILLIE_OCR_MODEL_CACHE (default ~/.cache/billieweather/ocr-models); (3) for the
// dictionary, the copy committed next to this script; (4) the benchmark lab's copy
// (tools/ocr-bench/models) when this is a full checkout; (5) the URL in the lock file. A download
// goes to the cache first and is only kept when its SHA-256 matches. Exit code 0 only when every
// file is present and verified; 1 on a hash mismatch, a failed download or a missing file.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const client = resolve(here, "../../../../..");
const outFlag = process.argv.indexOf("--out");
const target = outFlag >= 0 ? resolve(process.argv[outFlag + 1]) : join(client, "ocr-models");
const cache = process.env.BILLIE_OCR_MODEL_CACHE || join(homedir(), ".cache", "billieweather", "ocr-models");
const lab = resolve(client, "../../tools/ocr-bench/models");
const lock = JSON.parse(readFileSync(join(here, "models.lock.json"), "utf8"));
const checkOnly = process.argv.includes("--check");
const offline = process.argv.includes("--offline");

const sha256 = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
const verified = (path, entry) => existsSync(path) && sha256(path) === entry.sha256;

async function download(url, destination, entry) {
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest !== entry.sha256) throw new Error(`SHA-256 mismatch: got ${digest}, lock file says ${entry.sha256}`);
  writeFileSync(`${destination}.part`, bytes);
  renameSync(`${destination}.part`, destination);
}

let failed = false;
if (!checkOnly) { mkdirSync(target, { recursive: true }); mkdirSync(cache, { recursive: true }); }
for (const [name, entry] of Object.entries(lock.files)) {
  const destination = join(target, name);
  if (verified(destination, entry)) { console.log(`ok       ${name}`); continue; }
  if (checkOnly) {
    console.error(`MISSING  ${name}${existsSync(destination) ? " (present but its SHA-256 does not match the lock file)" : ""}`);
    failed = true;
    continue;
  }
  if (existsSync(destination)) rmSync(destination); // wrong bytes are never left in place
  const cached = join(cache, name);
  try {
    if (!verified(cached, entry)) {
      if (existsSync(cached)) rmSync(cached);
      const local = [join(here, name), join(lab, name)].find((path) => verified(path, entry));
      if (local) copyFileSync(local, cached);
      else if (!entry.url) throw new Error("no source: the file is not in the cache and has no download URL");
      else if (offline) throw new Error("not in the cache and --offline was given");
      else { console.log(`download ${name} (${entry.bytes} bytes)`); await download(entry.url, cached, entry); }
    }
    copyFileSync(cached, destination);
    if (!verified(destination, entry)) throw new Error("SHA-256 mismatch after copying");
    console.log(`fetched  ${name}`);
  } catch (error) {
    console.error(`FAILED   ${name}: ${error instanceof Error ? error.message : String(error)}`);
    failed = true;
  }
}
if (failed) {
  console.error(`PP-OCR models are NOT complete in ${target}; the engine will be left out of the build.`);
  process.exit(1);
}
console.log(`PP-OCR models verified in ${target} (cache: ${cache}).`);
