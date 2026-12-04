// Clean-up for QA D-24 (Rails browser OCR, src/railsOcr.ts).
/**
 * Model copies that earlier versions of this page left in IndexedDB through tesseract.js's own cache
 * (`cacheMethod: "write"`, idb-keyval's default database). They were read back without any integrity check
 * (QA D-24). They are no longer read; this removes them. It never creates the database: without
 * `indexedDB.databases()` (or without that database) it does nothing.
 */
export const LEGACY_MODEL_CACHE = { database: "keyval-store", store: "keyval", keys: ["./eng.traineddata", "./chi_sim.traineddata", "./chi_tra.traineddata"] } as const;

export async function purgeLegacyModelCache(idb: IDBFactory | undefined = globalThis.indexedDB): Promise<number> {
  if (!idb || typeof idb.databases !== "function") return 0;
  try {
    if (!(await idb.databases()).some((database) => database.name === LEGACY_MODEL_CACHE.database)) return 0;
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = idb.open(LEGACY_MODEL_CACHE.database);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      if (!db.objectStoreNames.contains(LEGACY_MODEL_CACHE.store)) return 0;
      const transaction = db.transaction(LEGACY_MODEL_CACHE.store, "readwrite");
      const store = transaction.objectStore(LEGACY_MODEL_CACHE.store);
      for (const key of LEGACY_MODEL_CACHE.keys) store.delete(key);
      await new Promise<void>((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
      });
      return LEGACY_MODEL_CACHE.keys.length;
    } finally {
      db.close();
    }
  } catch {
    return 0;
  }
}
