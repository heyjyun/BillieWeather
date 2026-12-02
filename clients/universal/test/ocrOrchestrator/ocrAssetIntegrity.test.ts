// OCR asset integrity and versioning (QA D-04, D-13): the build's manifest hashes every shipped asset,
// and the browser service worker caches and serves an asset only when its bytes match.
// The real public/ocr-sw.js runs in a sandbox with fake caches and network. Synthetic bytes only.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { OCR_ASSETS, OCR_MANIFEST, ocrAssetManifest } from "../../ocrAssets";

const ORIGIN = "https://app.example.test";
const sri = (bytes: Uint8Array) => `sha256-${createHash("sha256").update(bytes).digest("base64")}`;

class FakeCache {
  readonly entries = new Map<string, Response>();
  async match(request: Request | string, options?: { ignoreSearch?: boolean }) {
    const url = new URL(typeof request === "string" ? request : request.url, ORIGIN);
    if (options?.ignoreSearch) url.search = "";
    return this.entries.get(url.href)?.clone();
  }
  async put(request: Request | string, response: Response) {
    const url = new URL(typeof request === "string" ? request : request.url, ORIGIN);
    url.search = "";
    this.entries.set(url.href, response);
  }
}

function serviceWorker(network: (url: string) => Response | Promise<Response>) {
  const stores = new Map<string, FakeCache>();
  const caches = {
    open: async (name: string) => { if (!stores.has(name)) stores.set(name, new FakeCache()); return stores.get(name)!; },
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name),
  };
  const fetched: string[] = [];
  const listeners = new Map<string, (event: unknown) => void>();
  const self = { location: { origin: ORIGIN }, addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener), skipWaiting: () => undefined, clients: { claim: async () => undefined } };
  const fetch = async (input: Request | string) => { const url = typeof input === "string" ? input : input.url; fetched.push(new URL(url).pathname); return network(url); };
  runInNewContext(readFileSync(join(__dirname, "../../public/ocr-sw.js"), "utf8"), { self, caches, fetch, crypto: globalThis.crypto, btoa, URL, Response, Request, Uint8Array, String, Object, JSON, Promise });
  const request = async (path: string) => {
    let answer: Promise<Response> | undefined;
    listeners.get("fetch")!({ request: new Request(ORIGIN + path), respondWith: (value: Promise<Response>) => { answer = value; } });
    return answer ? answer : "passed-through";
  };
  const activate = async () => { let waiting: Promise<unknown> = Promise.resolve(); listeners.get("activate")!({ waitUntil: (value: Promise<unknown>) => { waiting = value; } }); await waiting; };
  return { request, activate, stores, fetched };
}

const WORKER = new TextEncoder().encode("synthetic worker v1");
const MODEL = new Uint8Array([1, 2, 3, 4, 5]);
const manifest = (version: string, files: Record<string, Uint8Array>) => ({ version, files: Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, sri(bytes)])) });

describe("OCR asset manifest", () => {
  it("hashes exactly the shipped assets, in Subresource Integrity format, with a content-derived version", () => {
    const built = ocrAssetManifest();
    expect(OCR_MANIFEST).toBe("ocr/manifest.json");
    expect(Object.keys(built.files).sort()).toEqual(Object.keys(OCR_ASSETS).sort());
    const [name, path] = Object.entries(OCR_ASSETS).find(([key]) => key === "ocr/worker.min.js")!;
    expect(built.files[name]).toBe(sri(readFileSync(path)));
    expect(built.version).toMatch(/^[0-9a-f]{16}$/);
    expect(ocrAssetManifest().version).toBe(built.version);
  });
});

describe("OCR service worker", () => {
  let files: Record<string, Uint8Array>;
  let served: Record<string, Uint8Array>;
  let current: ReturnType<typeof manifest> | null;
  let online: boolean;
  const network = (url: string) => {
    if (!online) throw new TypeError("offline");
    const path = new URL(url).pathname;
    if (path === "/ocr/manifest.json") return current ? new Response(JSON.stringify(current)) : new Response("", { status: 404 });
    const bytes = served[path.slice(1)];
    return bytes ? new Response(bytes as BlobPart) : new Response("", { status: 404 });
  };
  beforeEach(() => {
    files = { "ocr/worker.min.js": WORKER, "ocr/lang/eng.traineddata.gz": MODEL };
    served = { ...files };
    current = manifest("00000000000000a1", files);
    online = true;
  });

  it("caches a verified asset under the build's version and serves it from the cache afterwards", async () => {
    const sw = serviceWorker(network);
    const first = await sw.request("/ocr/worker.min.js?v=1") as Response;
    expect(new Uint8Array(await first.arrayBuffer())).toEqual(WORKER);
    const second = await sw.request("/ocr/worker.min.js") as Response;
    expect(new Uint8Array(await second.arrayBuffer())).toEqual(WORKER);
    expect(sw.fetched.filter((path) => path === "/ocr/worker.min.js")).toHaveLength(1);
    expect([...sw.stores.keys()].sort()).toEqual(["billie-ocr-assets-00000000000000a1", "billie-ocr-assets-meta"]);
  });

  it("refuses an asset whose bytes do not match the manifest, and never caches it", async () => {
    served["ocr/lang/eng.traineddata.gz"] = new Uint8Array([9, 9, 9]);
    const sw = serviceWorker(network);
    const response = await sw.request("/ocr/lang/eng.traineddata.gz") as Response;
    expect(response.status).toBe(502);
    expect(sw.stores.get("billie-ocr-assets-00000000000000a1")?.entries.size ?? 0).toBe(0);
  });

  it("a new build gets a new cache and the old version's cache is deleted", async () => {
    const old = serviceWorker(network);
    await old.request("/ocr/worker.min.js");
    // The same browser storage, now with a new build: carry the stores over to a fresh worker.
    const updated = new TextEncoder().encode("synthetic worker v2");
    served["ocr/worker.min.js"] = updated;
    current = manifest("00000000000000b2", { ...files, "ocr/worker.min.js": updated });
    const next = serviceWorker(network);
    for (const [name, store] of old.stores) next.stores.set(name, store);
    await next.activate();
    const response = await next.request("/ocr/worker.min.js") as Response;
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(updated);
    expect([...next.stores.keys()].sort()).toEqual(["billie-ocr-assets-00000000000000b2", "billie-ocr-assets-meta"]);
  });

  it("works offline from the last verified manifest and cache", async () => {
    const first = serviceWorker(network);
    await first.request("/ocr/worker.min.js");
    online = false;
    const offline = serviceWorker(network);
    for (const [name, store] of first.stores) offline.stores.set(name, store);
    const response = await offline.request("/ocr/worker.min.js") as Response;
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(WORKER);
  });

  it("caches nothing without a manifest or for unknown files, and ignores everything outside /ocr/", async () => {
    current = null;
    const sw = serviceWorker(network);
    const response = await sw.request("/ocr/worker.min.js") as Response;
    expect(response.status).toBe(200);
    expect([...sw.stores.keys()]).toEqual(["billie-ocr-assets-meta"]);
    current = manifest("00000000000000a1", files);
    const other = serviceWorker(network);
    expect((await other.request("/ocr/unknown.bin") as Response).status).toBe(404);
    expect(other.stores.get("billie-ocr-assets-00000000000000a1")).toBeUndefined();
    expect(await other.request("/statement.pdf")).toBe("passed-through");
    expect(await other.request("/ocr/manifest.json")).toBe("passed-through");
  });
});
