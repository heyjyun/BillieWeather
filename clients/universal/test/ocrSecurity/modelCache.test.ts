// QA D-24: tesseract.js's own model cache (cacheMethod "write"; IndexedDB in browsers) is read back before the
// network and never re-hashed. The engine no longer uses it anywhere, and the Rails page removes old copies.
// The tamper test drives the REAL tesseract.js worker-script loadLanguage (the code that reads the cache),
// with a fake storage adapter holding a tampered model. Synthetic bytes only.
import { createRequire } from "node:module";
import { gunzipSync, gzipSync } from "node:zlib";
import { LEGACY_MODEL_CACHE, purgeLegacyModelCache } from "../../src/services/ocr/legacyModelCache";
import { tesseractEngine } from "../../src/services/ocr/tesseractEngine";

const { createWorker } = vi.hoisted(() => ({ createWorker: vi.fn() }));
vi.mock("tesseract.js", () => ({ createWorker, OEM: { LSTM_ONLY: 1 } }));

const require = createRequire(import.meta.url);
const GENUINE = gzipSync(Buffer.from("genuine synthetic model"));
const TAMPERED = gzipSync(Buffer.from("tampered synthetic model"));

/** Runs tesseract.js's real loadLanguage for "eng" with a fake adapter whose cache holds a tampered copy. */
async function loadLanguage(cacheMethod: string) {
  const script = require("tesseract.js/src/worker-script/index.js") as { setAdapter(adapter: unknown): void; dispatchHandlers(packet: unknown, send: (packet: { status: string; data: unknown }) => void): void };
  const used: string[] = [];
  const adapter = {
    readCache: vi.fn(async () => new Uint8Array(TAMPERED)),
    writeCache: vi.fn(async () => undefined),
    deleteCache: vi.fn(async () => undefined),
    fetch: vi.fn(async () => new Response(new Uint8Array(GENUINE))),
    gunzip: (data: Uint8Array) => { const text = gunzipSync(data); used.push(text.toString()); return new Uint8Array(text); },
  };
  script.setAdapter(adapter);
  const status = await new Promise<string>((resolve) => {
    script.dispatchHandlers({ workerId: "w", jobId: "j", action: "loadLanguage", payload: { langs: "eng", options: { langPath: "https://app.example.test/ocr/lang", cacheMethod, gzip: true, lstmOnly: true } } },
      (packet) => { if (packet.status !== "progress") resolve(packet.status); });
  });
  return { status, adapter, used };
}

describe("D-24: Tesseract model cache", () => {
  it("baseline (the defect): with cacheMethod \"write\" the real loader uses a tampered cached model without checking it", async () => {
    const { status, adapter, used } = await loadLanguage("write");
    expect(status).toBe("resolve");
    expect(adapter.readCache).toHaveBeenCalled();
    expect(adapter.fetch).not.toHaveBeenCalled();
    expect(used).toEqual(["tampered synthetic model"]);
  });

  it("with cacheMethod \"none\" the real loader never reads or writes the cache: the tampered copy is ignored", async () => {
    const { status, adapter, used } = await loadLanguage("none");
    expect(status).toBe("resolve");
    expect(adapter.readCache).not.toHaveBeenCalled();
    expect(adapter.writeCache).not.toHaveBeenCalled();
    expect(adapter.fetch).toHaveBeenCalledWith("https://app.example.test/ocr/lang/eng.traineddata.gz");
    expect(used).toEqual(["genuine synthetic model"]);
  });

  it("the engine refuses any cache method other than \"none\", and always starts the worker with \"none\"", async () => {
    expect(() => tesseractEngine({ workerPath: "w", corePath: "c", langPath: "l", cacheMethod: "write" as never })).toThrow(/D-24/);
    expect(() => tesseractEngine({ workerPath: "w", corePath: "c", langPath: "l", cacheMethod: "refresh" as never })).toThrow(/D-24/);
    createWorker.mockReset();
    createWorker.mockResolvedValue({ recognize: vi.fn(async () => ({ data: { blocks: [] } })), reinitialize: vi.fn(), terminate: vi.fn(async () => undefined) });
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 10, 0, 0, 0, 10, 8, 2, 0, 0, 0]);
    await tesseractEngine({ workerPath: "w", corePath: "c", langPath: "l", cacheMethod: "none" }).recognize({ images: [{ page: 1, bytes: png, kind: "png" }], languages: ["en"] });
    expect(createWorker).toHaveBeenCalledOnce();
    expect(createWorker.mock.calls[0][2]).toMatchObject({ cacheMethod: "none" });
  });

  it("no app or website entry point asks for the cache", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    for (const file of ["src/railsOcr.ts", "src/services/ocrEngine.ts"]) {
      const source = readFileSync(join(__dirname, "../..", file), "utf8");
      expect(source).toMatch(/cacheMethod: "none"/);
      expect(source).not.toMatch(/cacheMethod: "(write|refresh|readOnly)"/);
    }
  });
});

/** Minimal IndexedDB stand-in: one database holding one object store. */
function fakeIndexedDb(databases: Record<string, Map<string, unknown>> | null, stores = ["keyval"]) {
  const opened: string[] = [];
  const factory = {
    databases: databases === null ? undefined : async () => Object.keys(databases).map((name) => ({ name, version: 1 })),
    open(name: string) {
      opened.push(name);
      const request: { result?: unknown; error: null; onsuccess?: () => void; onerror?: () => void } = { error: null };
      queueMicrotask(() => {
        const data = databases![name];
        request.result = {
          objectStoreNames: { contains: (store: string) => stores.includes(store) },
          close: () => undefined,
          transaction() {
            const transaction: { oncomplete?: () => void; onerror?: () => void; onabort?: () => void; error: null; objectStore: () => unknown } = {
              error: null, objectStore: () => ({ delete: (key: string) => data.delete(key) }),
            };
            queueMicrotask(() => transaction.oncomplete?.());
            return transaction;
          },
        };
        request.onsuccess?.();
      });
      return request;
    },
  };
  return { factory: factory as unknown as IDBFactory, opened };
}

describe("D-24: old model copies left by the Rails page", () => {
  it("are deleted, and nothing else in that database is touched", async () => {
    const store = new Map<string, unknown>([...LEGACY_MODEL_CACHE.keys.map((key) => [key, "model"] as const), ["other", 1]]);
    const { factory } = fakeIndexedDb({ "keyval-store": store });
    expect(await purgeLegacyModelCache(factory)).toBe(3);
    expect([...store.keys()]).toEqual(["other"]);
  });

  it("the database is never created: absent database or no databases() means no open()", async () => {
    const absent = fakeIndexedDb({ other: new Map() });
    expect(await purgeLegacyModelCache(absent.factory)).toBe(0);
    expect(absent.opened).toEqual([]);
    const old = fakeIndexedDb(null);
    expect(await purgeLegacyModelCache(old.factory)).toBe(0);
    expect(old.opened).toEqual([]);
    expect(await purgeLegacyModelCache(undefined)).toBe(0);
  });

  it("a database without the store is left alone", async () => {
    const { factory } = fakeIndexedDb({ "keyval-store": new Map() }, []);
    expect(await purgeLegacyModelCache(factory)).toBe(0);
  });
});
