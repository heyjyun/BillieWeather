import { API_ORIGIN } from "./account";

export const classificationKinds = ["account_categories", "account_tags", "user_institutions"] as const;
export type ClassificationKind = typeof classificationKinds[number];
export type SharedRow = { id: number; revision: string; name: string; parent_id?: number | null; built_in_key?: string | null; hidden?: boolean };
export type SharedChange =
  | { action: "create"; uuid: string; name: string; parent_id?: number | null }
  | { action: "rename"; id: number; revision: string; name: string }
  | { action: "hidden"; id: number; revision: string; hidden: boolean }
  | { action: "move" | "merge"; id: number; revision: string; target: number | null; target_revision?: string }
  | { action: "remove"; id: number; revision: string }
  | { action: "defaults" };

export class SharedChangeError extends Error {
  constructor(readonly status: number) { super("classification_" + status); }
}

const collections = { account_categories: "categories", account_tags: "tags", user_institutions: "institutions" } as const;
function routeId(value: number): string {
  if (!Number.isSafeInteger(value) || value <= 0) throw new SharedChangeError(422);
  return "/" + value;
}

async function request(token: string, kind: ClassificationKind, method: string, suffix: string, body?: object, etag?: string) {
  if (!classificationKinds.includes(kind) || !token) throw new SharedChangeError(401);
  const response = await fetch(API_ORIGIN + "/api/client/v1/" + kind + suffix, { method, credentials: "omit", cache: "no-store", redirect: "error",
    headers: { Accept: "application/json", Authorization: "Bearer " + token, ...(body ? { "Content-Type": "application/json" } : {}), ...(etag ? { "If-None-Match": etag } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}) });
  if (!response.ok && response.status !== 304) throw new SharedChangeError(response.status);
  return response;
}
export async function readSharedClassification(token: string, kind: ClassificationKind, etag?: string) {
  const response = await request(token, kind, "GET", "", undefined, etag);
  if (response.status === 304) return null;
  const json = await response.json();
  const rows: SharedRow[] = json[collections[kind]];
  if (!Array.isArray(rows) || rows.some(row => !Number.isSafeInteger(row.id) || typeof row.name !== "string" || !/^[a-f0-9]{64}$/.test(row.revision))) throw new SharedChangeError(502);
  return { rows, etag: response.headers.get("ETag") ?? undefined };
}
export async function writeSharedClassification(token: string, kind: ClassificationKind, change: SharedChange) {
  if (change.action === "create") return request(token, kind, "POST", "", { uuid: change.uuid, name: change.name, ...(kind === "account_categories" ? { parent_id: change.parent_id } : {}) });
  if (change.action === "defaults" && kind === "account_categories") return request(token, kind, "POST", "/restore_defaults");
  if (change.action === "defaults") throw new SharedChangeError(422);
  const path = routeId(change.id);
  const revision = change.revision;
  switch (change.action) {
    case "rename": return request(token, kind, "PATCH", path, { revision, name: change.name });
    case "hidden": return request(token, kind, "PATCH", path, { revision, hidden: change.hidden });
    case "remove": return request(token, kind, "DELETE", path, { revision });
    case "merge": return request(token, kind, "POST", path + "/merge", { revision, target_id: change.target, target_revision: change.target_revision });
    case "move": return request(token, kind, "POST", path + "/move", { revision, parent_id: change.target, target_revision: change.target_revision });
  }
}
