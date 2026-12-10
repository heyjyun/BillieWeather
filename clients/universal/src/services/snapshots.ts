// Deleting the automatic pre-migration copies of a database (src-tauri/src/snapshot.rs). Listing and opening
// them is in platform.ts; this is its own module so the deletion rule can be tested on its own.

/**
 * Deletes the automatic copies of one database slot (native app only; the browser preview has none), and
 * returns how many there were. Called before that database's data is deleted: the copies hold exactly what
 * is being deleted, and "Open as a new database" would bring it back (docs/architecture/data-lifecycle.md).
 */
export async function deleteSnapshots(slot: number): Promise<number> {
  if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return 0;
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<number>("snapshot_delete", { slot });
}
