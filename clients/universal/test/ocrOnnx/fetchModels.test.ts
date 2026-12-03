// src/services/ocr/onnx/models/fetch-models.mjs: what a build runs before it ships the onnx engine
// (scripts/tauri.mjs ensureOcrModels). The script is copied into a scratch checkout with a synthetic
// lock file, so these tests never touch the real models, the real cache or the network: "downloads"
// come from a temporary server on 127.0.0.1.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PPOCR_MODEL_FILES } from "../../src/services/ocr/onnx/assetNames";

const CLIENT = join(__dirname, "../..");
const SCRIPT = join(CLIENT, "src/services/ocr/onnx/models/fetch-models.mjs");
const LOCK = join(CLIENT, "src/services/ocr/onnx/models/models.lock.json");
const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");

const MODEL = Buffer.from("synthetic model bytes, not a network");
const DICT = Buffer.from("1\n2\n.\n");
const WRONG = Buffer.from("tampered bytes");

let server: Server;
let origin = "";
const hits: string[] = [];
const served = new Map<string, Buffer>();

beforeAll(async () => {
  server = createServer((request, response) => {
    hits.push(request.url ?? "");
    const body = served.get(request.url ?? "");
    if (!body) { response.statusCode = 404; response.end(); return; }
    response.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => { await new Promise((resolve) => server.close(resolve)); });

let root = "";
let script = "";
let out = "";
let cache = "";

/** A scratch checkout: clients/universal/src/services/ocr/onnx/models/{fetch-models.mjs, models.lock.json, committed dictionary}. */
function checkout(lock: Record<string, { sha256: string; bytes: number; url?: string }>, committed: Record<string, Buffer> = {}) {
  const models = join(root, "repo/clients/universal/src/services/ocr/onnx/models");
  mkdirSync(models, { recursive: true });
  script = join(models, "fetch-models.mjs");
  copyFileSync(SCRIPT, script);
  writeFileSync(join(models, "models.lock.json"), JSON.stringify({ files: lock }));
  for (const [name, bytes] of Object.entries(committed)) writeFileSync(join(models, name), bytes);
}

function run(...args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, [script, "--out", out, ...args], { env: { ...process.env, BILLIE_OCR_MODEL_CACHE: cache }, timeout: 30_000 }, (error, stdout, stderr) => {
      resolve({ code: error ? (typeof error.code === "number" ? error.code : 1) : 0, stdout, stderr });
    });
  });
}

const entry = (bytes: Buffer, url?: string) => ({ sha256: sha256(bytes), bytes: bytes.length, ...(url ? { url } : {}) });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "billie-fetch-models-"));
  out = join(root, "out");
  cache = join(root, "cache");
  hits.length = 0;
  served.clear();
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

describe("fetch-models.mjs", () => {
  it("downloads into the cache, verifies, copies to the target and exits 0; a second run uses the cache", async () => {
    served.set("/a.onnx", MODEL);
    checkout({ "a.onnx": entry(MODEL, `${origin}/a.onnx`), "a.dict.txt": entry(DICT) }, { "a.dict.txt": DICT });
    const first = await run();
    expect(first.code).toBe(0);
    expect(readFileSync(join(out, "a.onnx"))).toEqual(MODEL);
    expect(readFileSync(join(out, "a.dict.txt"))).toEqual(DICT); // the committed dictionary
    expect(readFileSync(join(cache, "a.onnx"))).toEqual(MODEL);
    expect(hits).toEqual(["/a.onnx"]);
    rmSync(out, { recursive: true });
    expect((await run()).code).toBe(0);
    expect(hits).toEqual(["/a.onnx"]); // from the cache, no second download
  });

  it("a download whose SHA-256 does not match the lock file exits 1 and leaves no bytes anywhere", async () => {
    served.set("/a.onnx", WRONG);
    checkout({ "a.onnx": entry(MODEL, `${origin}/a.onnx`) });
    const result = await run();
    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/FAILED\s+a\.onnx: SHA-256 mismatch/);
    expect(existsSync(join(out, "a.onnx"))).toBe(false);
    expect(readdirSync(cache)).toEqual([]); // not even a .part file
  });

  it("wrong bytes already in the target and in the cache are deleted, and the run exits 1 when no good copy exists", async () => {
    checkout({ "a.onnx": entry(MODEL) });
    mkdirSync(out, { recursive: true }); mkdirSync(cache, { recursive: true });
    writeFileSync(join(out, "a.onnx"), WRONG);
    writeFileSync(join(cache, "a.onnx"), WRONG);
    const result = await run();
    expect(result.code).toBe(1);
    expect(existsSync(join(out, "a.onnx"))).toBe(false);
    expect(existsSync(join(cache, "a.onnx"))).toBe(false);
  });

  it("wrong bytes in the target are replaced by a verified copy (here: the benchmark lab's)", async () => {
    checkout({ "a.onnx": entry(MODEL) });
    const lab = join(root, "repo/tools/ocr-bench/models");
    mkdirSync(lab, { recursive: true });
    writeFileSync(join(lab, "a.onnx"), MODEL);
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, "a.onnx"), WRONG);
    expect((await run()).code).toBe(0);
    expect(readFileSync(join(out, "a.onnx"))).toEqual(MODEL);
  });

  it("--check only verifies: never copies, downloads or deletes, and exits 1 on anything missing or wrong", async () => {
    served.set("/a.onnx", MODEL);
    checkout({ "a.onnx": entry(MODEL, `${origin}/a.onnx`), "a.dict.txt": entry(DICT) }, { "a.dict.txt": DICT });
    const missing = await run("--check");
    expect(missing.code).toBe(1);
    expect(missing.stderr).toMatch(/MISSING\s+a\.onnx/);
    expect(existsSync(out)).toBe(false);
    expect(existsSync(cache)).toBe(false);
    expect(hits).toEqual([]);
    mkdirSync(out);
    writeFileSync(join(out, "a.onnx"), WRONG);
    writeFileSync(join(out, "a.dict.txt"), DICT);
    const wrong = await run("--check");
    expect(wrong.code).toBe(1);
    expect(wrong.stderr).toMatch(/a\.onnx \(present but its SHA-256 does not match/);
    expect(readFileSync(join(out, "a.onnx"))).toEqual(WRONG);
    writeFileSync(join(out, "a.onnx"), MODEL);
    expect((await run("--check")).code).toBe(0);
  });

  it("--offline uses the cache and local copies but never the network", async () => {
    served.set("/a.onnx", MODEL);
    checkout({ "a.onnx": entry(MODEL, `${origin}/a.onnx`) });
    const offline = await run("--offline");
    expect(offline.code).toBe(1);
    expect(offline.stderr).toMatch(/--offline/);
    expect(hits).toEqual([]);
    mkdirSync(cache, { recursive: true });
    writeFileSync(join(cache, "a.onnx"), MODEL);
    expect((await run("--offline")).code).toBe(0);
    expect(readFileSync(join(out, "a.onnx"))).toEqual(MODEL);
    expect(hits).toEqual([]);
  });
});

describe("models.lock.json and the committed dictionary", () => {
  const lock = JSON.parse(readFileSync(LOCK, "utf8")) as { files: Record<string, { sha256: string; bytes: number; url?: string; license: string }> };

  it("lists exactly the engine's four files, every one Apache-2.0 with a SHA-256, and the weights with an https URL", () => {
    expect(Object.keys(lock.files).sort()).toEqual(Object.values(PPOCR_MODEL_FILES).sort());
    for (const [name, file] of Object.entries(lock.files)) {
      expect(file.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(file.license).toBe("Apache-2.0");
      if (name.endsWith(".onnx")) expect(file.url).toMatch(/^https:\/\//);
    }
  });

  it("the committed dictionary matches its lock entry (the weights themselves are never committed)", () => {
    const dictionary = readFileSync(join(CLIENT, "src/services/ocr/onnx/models", PPOCR_MODEL_FILES.dictionary));
    expect(sha256(dictionary)).toBe(lock.files[PPOCR_MODEL_FILES.dictionary].sha256);
    expect(dictionary.length).toBe(lock.files[PPOCR_MODEL_FILES.dictionary].bytes);
    for (const name of [PPOCR_MODEL_FILES.detector, PPOCR_MODEL_FILES.recognizer, PPOCR_MODEL_FILES.classifier]) {
      expect(existsSync(join(CLIENT, "src/services/ocr/onnx/models", name))).toBe(false);
    }
  });

  it("ocr-models/ is gitignored", () => {
    expect(readFileSync(join(CLIENT, ".gitignore"), "utf8").split("\n")).toContain("ocr-models/");
  });
});
