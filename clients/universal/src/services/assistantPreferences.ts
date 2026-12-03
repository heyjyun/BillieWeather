import type { AssistantState, Feedback } from "../../../../public/next-steps.mjs";
import { API_ORIGIN } from "./account";
import type { FinanceStore, SqlStatement } from "./store";

// Explicit thumbs up/down on one AI Insight card, keyed "insight_rating:<id>" — a different shape
// from the dismiss/defer Feedback above ("rating" + reason codes + free text, not "status"). See
// Finance::AssistantFeedback::RATING_SUBJECT/apply_rating (server) for the authoritative validation;
// this client only needs to recognize the shape well enough to queue and replay it.
export type Rating = {rating: "helpful" | "not_helpful"; reasons?: string[]; note?: string};
type Style = "concise" | "detailed" | "table";
const styleKey = "response_style";
type Value = Feedback | Rating | Style;
type Pending = {value: Value | null; expected: Value | null};

const fixedPortable = new Set(["account", "import", "classify", "duplicates", "matches", "budget", "forecast", "report"]);
// `insight:<id>` (dismiss/defer) and `insight_rating:<id>` (thumbs feedback) both name a
// Finance::Insight row — a single global Postgres id every client already shares — so unlike other
// per-record subjects (reconcile/discover/recurring/categories_review, all local device ids) they are
// portable. Mirrors Finance::AssistantFeedback::INSIGHT_SUBJECT/RATING_SUBJECT exactly.
const insightSubject = /^insight:[1-9]\d{0,18}$/;
const insightRatingSubject = /^insight_rating:[1-9]\d{0,18}$/;
function isPortableKey(key: string): boolean {
  return key === styleKey || fixedPortable.has(key) || insightSubject.test(key) || insightRatingSubject.test(key);
}
// A rating queues for sync on every write or withdrawal (there's no "status" to gate on); a
// Feedback-shaped choice only queues for its dismiss/defer decisions, matching the server's
// Finance::AssistantFeedback.portable filter exactly so a queued write is never rejected on arrival.
function shouldQueueForSync(key: string, value: Value | null): boolean {
  if (key === styleKey) return value === null || isStyle(value);
  if (insightRatingSubject.test(key)) return true;
  return value !== null && typeof value === "object" && "status" in value && ["deferred", "dismissed"].includes(value.status);
}

// Retired visibility switches. AI Insight is always on, so rows an earlier version stored for these
// keys are ignored and removed; they never suppress recommendations.
const legacy = ["enabled", "organization", "planning"];

/** `undefined` = not a recognized shape, skip; `null` = an intentional withdrawal (valid, send as-is). */
function isStyle(value: unknown): value is Style {
  return value === "concise" || value === "detailed" || value === "table";
}

function wireValue(key: string, input: unknown): Value | null | undefined {
  if (input === null || input === undefined) return null;
  if (key === styleKey) return isStyle(input) ? input : undefined;
  if (typeof input !== "object") return undefined;
  if ("status" in input) {
    if ((input.status === "deferred" || input.status === "completed") && "until" in input && Number.isSafeInteger(input.until)) return {status: input.status, until: Number(input.until)};
    if (["accepted", "completed", "dismissed", "invalidated"].includes(String(input.status))) return {status: input.status as Feedback["status"]};
    return undefined;
  }
  if ("rating" in input && ["helpful", "not_helpful"].includes(String((input as Record<string, unknown>).rating))) {
    const raw = input as Record<string, unknown>;
    const rating = raw.rating as Rating["rating"];
    const reasons = Array.isArray(raw.reasons) ? raw.reasons.map(String) : undefined;
    const note = (typeof raw.note === "string" && raw.note) ? raw.note : undefined;
    return {rating, ...(reasons ? {reasons} : {}), ...(note ? {note} : {})};
  }
  return undefined;
}

const prefix = "assistant.state.";
const pendingPrefix = "assistant.pending.";
const remotePrefix = "assistant.remote.";
const upsert = (key: string, value: unknown): SqlStatement => ({
  sql: "INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", params: [key,JSON.stringify(value)],
});
export async function assistantState(store: FinanceStore): Promise<AssistantState> {
  const rows = await store.sql.select<{key:string;value:string}>("SELECT key,value FROM settings WHERE key LIKE 'assistant.state.%'");
  return Object.fromEntries(rows.map(row => [row.key.slice(prefix.length), JSON.parse(row.value)]).filter(([key, value]) => !legacy.includes(key) && value !== null));
}
export async function saveAssistantChoice(store: FinanceStore, key: string, value: Value | null, expectedLocal?: Value | null) {
  if (key === styleKey && value !== null && !isStyle(value)) throw new Error("invalid_preference");
  if (expectedLocal !== undefined && JSON.stringify((await assistantState(store))[key] ?? null) !== JSON.stringify(expectedLocal)) return;
  const changes = [upsert(prefix + key, value)];
  if (isPortableKey(key) && shouldQueueForSync(key, value)) {
    const expected = JSON.parse(await store.ledger.setting(remotePrefix + key) ?? "null") as Value | null;
    changes.push(upsert(pendingPrefix + key, {value,expected}));
  }
  await store.sql.transaction(changes);
}

const flights = new WeakMap<FinanceStore, {again:boolean; done:Promise<void>}>();
export function syncAssistantChoices(store: FinanceStore, token: string): Promise<void> {
  const running = flights.get(store);
  if (running) {
    running.again = true;
    return running.done;
  }
  const job = {again:false,done:Promise.resolve()};
  flights.set(store,job);
  job.done = (async () => {
    do {
      job.again = false;
      await exchange(store,token);
    } while (job.again);
  })().finally(() => flights.delete(store));
  return job.done;
}
async function exchange(store: FinanceStore, token: string) {
  const url = API_ORIGIN + "/api/client/v1/assistant_preferences";
  const request = async (method: string, body?: unknown): Promise<AssistantState> => {
    const response = await fetch(url, { method, cache: "no-store", credentials: "omit", signal: AbortSignal.timeout(8000),
      headers: {Authorization: "Bearer " + token, "Content-Type":"application/json", Accept:"application/json"}, body: body ? JSON.stringify(body) : undefined });
    if (!response.ok) throw new Error("sync_unavailable");
    return response.json();
  };
  await store.sql.transaction(legacy.flatMap(key => [prefix, pendingPrefix, remotePrefix].map(p => ({sql:"DELETE FROM settings WHERE key=?", params:[p + key]}))));
  const queue = await store.sql.select<{key:string;value:string}>("SELECT key,value FROM settings WHERE key LIKE 'assistant.pending.%'");
  let remote = await request("GET");
  for (const row of queue) {
    const key = row.key.slice(pendingPrefix.length);
    if (!isPortableKey(key)) continue;
    const item = JSON.parse(row.value) as Pending;
    const value = wireValue(key, item.value);
    if (value === undefined) continue;
    remote = await request("PUT", {key, value, expected: wireValue(key, item.expected) ?? null});
    // A newer offline decision may have arrived while this request was in flight.
    await store.sql.transaction([
      {sql:"DELETE FROM settings WHERE key=? AND value=?", params:[row.key,row.value]},
      upsert(remotePrefix + key,remote[key] ?? null),
      {sql:"UPDATE settings SET value=json_set(value,'$.expected',json(?)) WHERE key=?", params:[JSON.stringify(remote[key] ?? null),row.key]},
    ]);
  }
  const changes: SqlStatement[] = [];
  // The preferences endpoint returns a complete snapshot. A withdrawn style must also
  // disappear from the private book, unless a newer local edit is awaiting sync.
  if (!(styleKey in remote)) changes.push({
    sql: "DELETE FROM settings WHERE key IN (?,?) AND NOT EXISTS(SELECT 1 FROM settings WHERE key=?)",
    params: [prefix + styleKey, remotePrefix + styleKey, pendingPrefix + styleKey],
  });
  for (const key of Object.keys(remote)) {
    if (legacy.includes(key)) continue;
    const value = remote[key];
    if (value === undefined || (key === styleKey && !isStyle(value))) continue;
    changes.push(upsert(remotePrefix + key,value), {sql:"INSERT INTO settings(key,value) SELECT ?,? WHERE NOT EXISTS(SELECT 1 FROM settings WHERE key=?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      params:[prefix+key,JSON.stringify(value),pendingPrefix+key]});
  }
  if (changes.length) await store.sql.transaction(changes);
}
