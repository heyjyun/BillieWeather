// Offline cache for the on-device OCR engine in browsers (not used inside the Tauri apps, whose
// assets are bundled files). Caches ONLY this origin's /ocr/ files: the Tesseract worker, WASM
// core and language models. Documents, images, recognized text and financial data are never seen
// or stored here: requests for anything else pass straight through.
//
// Integrity and versions (QA D-04, D-13): the build publishes /ocr/manifest.json with the SHA-256 of
// every asset (ocrAssets.ts). An asset is cached, and served from the network, only when its bytes
// match; a mismatch is refused. The cache is named after the manifest version, so a new build never
// serves an old file, and caches of other versions are deleted. Without a manifest nothing is
// cached and requests go to the network unchanged.
const PREFIX = "billie-ocr-assets-";
const META = `${PREFIX}meta`;
const MANIFEST = "/ocr/manifest.json";
const SRI = /^sha256-[A-Za-z0-9+/]{43}=$/;

let current = null;

function valid(manifest) {
  return manifest && typeof manifest.version === "string" && /^[0-9a-f]{16}$/.test(manifest.version) && manifest.files && typeof manifest.files === "object"
    && Object.values(manifest.files).every((hash) => typeof hash === "string" && SRI.test(hash)) ? manifest : null;
}

/** This build's manifest: from the network first (a new build is seen at once), else the last verified copy. */
async function loadManifest() {
  const meta = await caches.open(META);
  try {
    const response = await fetch(new URL(MANIFEST, self.location.origin).href, { cache: "no-store" });
    const manifest = response.ok ? valid(await response.json()) : null;
    if (manifest) {
      await meta.put(MANIFEST, new Response(JSON.stringify(manifest), { headers: { "Content-Type": "application/json" } }));
      return manifest;
    }
  } catch {
    // Offline: fall through to the stored copy.
  }
  const stored = await meta.match(MANIFEST);
  return stored ? valid(await stored.json().catch(() => null)) : null;
}

function manifest() {
  current ??= loadManifest().then(async (loaded) => {
    if (loaded) for (const key of await caches.keys()) if (key.startsWith(PREFIX) && key !== META && key !== PREFIX + loaded.version) await caches.delete(key);
    return loaded;
  }, () => null);
  return current;
}

async function sha256(buffer) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", buffer));
  let binary = "";
  for (const byte of digest) binary += String.fromCharCode(byte);
  return `sha256-${btoa(binary)}`;
}

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => {
  current = null; // a new worker reads the new build's manifest
  event.waitUntil((async () => {
    await manifest();
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== self.location.origin || !url.pathname.startsWith("/ocr/") || url.pathname === MANIFEST) return;
  event.respondWith((async () => {
    const loaded = await manifest();
    const expected = loaded?.files[url.pathname.slice(1)];
    if (!expected) return fetch(event.request); // unknown file or no manifest: never cached
    const cache = await caches.open(PREFIX + loaded.version);
    const hit = await cache.match(event.request, { ignoreSearch: true });
    if (hit) return hit; // verified when it was stored
    const response = await fetch(event.request);
    if (!response.ok) return response;
    if ((await sha256(await response.clone().arrayBuffer())) !== expected) {
      return new Response("", { status: 502, statusText: "OCR asset failed its integrity check" });
    }
    await cache.put(event.request, response.clone());
    return response;
  })());
});
