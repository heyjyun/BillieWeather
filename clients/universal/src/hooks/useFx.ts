import { useEffect, useState } from "react";
import { localToday, valuationCurrencies, type FxSnapshot } from "@billie/finance-core";
import { useAccount } from "./useAccount";
import { useFinance } from "./useFinance";
import { FxCache } from "../services/fxCache";
import { fetchFx, fetchFxHistory, fetchFxSelections, type FxPreferences } from "../services/webSync";

function isPreference(value: unknown): value is FxPreferences {
  if (!value || typeof value !== "object") return false;
  const pref = value as Partial<FxPreferences>;
  return typeof pref.base_currency === "string" && valuationCurrencies.includes(pref.base_currency) &&
    [pref.fx_auto_refresh, pref.fx_show_original, pref.fx_show_change].every(field => typeof field === "boolean");
}

// Every page with money on it (Accounts, Manual, FX position, Currency settings) calls useFx, and each
// mount used to download the FX archive again. Mounts within FX_SHARE_MS share one request per token and
// known archive version; an explicit refresh (refresh()) always asks the server again.
export const FX_SHARE_MS = 60_000;
type FxReply = Awaited<ReturnType<typeof fetchFx>>;
const sharedFx = new Map<string, {at: number; reply: Promise<FxReply>}>();

export function sharedFetchFx(token: string, known: string | null | undefined, force = false, now = Date.now()): Promise<FxReply> {
  for (const [key, entry] of sharedFx) if (now - entry.at >= FX_SHARE_MS) sharedFx.delete(key);
  const key = `${token}\u0000${known ?? ""}`;
  const hit = sharedFx.get(key);
  if (hit && !force) return hit.reply;
  const reply = fetchFx(token, known);
  sharedFx.set(key, {at: now, reply});
  reply.catch(() => { if (sharedFx.get(key)?.reply === reply) sharedFx.delete(key); });
  return reply;
}

export function clearSharedFx() { sharedFx.clear(); }

export function useFx() {
  const { store, currency } = useFinance();
  const { offline, getToken } = useAccount();
  const token = offline ? null : getToken?.();
  const [refreshing, setRefreshing] = useState(false);
  const [revision, reload] = useState(0);
  const [result, setResult] = useState<{owner: typeof store; preferences: FxPreferences; sheet: FxSnapshot | null; previous: FxSnapshot | null; offline: boolean; lastSuccess: string | null}>();
  useEffect(() => {
    if (!store?.sql) return;
    const cache = new FxCache(store.sql);
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      setRefreshing(true);
      let prefs: FxPreferences = {base_currency: currency || "USD", fx_auto_refresh: true, fx_show_original: true, fx_show_change: false};
      let lastSuccess: string | null = null;
      let sheet: FxSnapshot | null = null;
      let previous: FxSnapshot | null = null;
      let disconnected = true;
      try {
        const saved = await store.ledger.setting("fx.preferences");
        if (saved) {
          const parsed: unknown = JSON.parse(saved);
          if (isPreference(parsed)) prefs = parsed;
        }
        lastSuccess = await store.ledger.setting("fx.last_success");
        sheet = await cache.asOf(localToday());
        if (token && active) {
          const initialized = await store.ledger.setting("fx.history_latest");
          const known = initialized ? await store.ledger.setting("fx.archive_version") : null;
          const remote = await sharedFetchFx(token, known, revision > 0);
          if (!active) return;
          if (!isPreference(remote.preferences)) throw new Error("invalid_fx_preferences");
          if (remote.archive) await cache.saveRecent(remote.archive);
          if (remote.snapshot && remote.synchronized_at) {
            await cache.saveBatch([{snapshot: remote.snapshot, synchronized_at: remote.synchronized_at, selection_revision: remote.selection_revision}]);
          }
          if (typeof remote.selection_through === "number" && Number.isSafeInteger(remote.selection_through)) {
            await cache.resumeSelections(remote.selection_through, after => fetchFxSelections(token, after)).catch(() => {});
            if (!active) return;
          }
          prefs = remote.preferences;
          lastSuccess = remote.last_success;
          await store.sql.transaction([
            {sql:"INSERT OR REPLACE INTO settings(key,value) VALUES('fx.archive_version',?)",params:[remote.archive_version ?? ""]},
            {sql:"INSERT OR REPLACE INTO settings(key,value) VALUES('fx.preferences',?)",params:[JSON.stringify(prefs)]},
            {sql:"INSERT OR REPLACE INTO settings(key,value) VALUES('fx.last_success',?)",params:[lastSuccess || ""]},
          ]);
          sheet = await cache.asOf(localToday());
          disconnected = false;
          if (active) {
            // Latest rates are available immediately. A failed history request resumes at the saved day.
            void cache.resumeHistory(day => fetchFxHistory(token, day)).catch(() => {});
          }
        }
      } catch { /* The previously synchronized sheet remains usable offline. */ }
      if (sheet && prefs.fx_show_change) {
        const before = new Date(Date.parse(sheet.effective_on + "T00:00:00Z") - 86400000).toISOString().slice(0, 10);
        try { previous = await cache.asOf(before); } catch { /* Prior evidence may be unavailable offline. */ }
      }
      if (active) {
        setRefreshing(false);
        setResult({owner:store, preferences:prefs, sheet, previous, offline:disconnected, lastSuccess});
        if (prefs.fx_auto_refresh) timer = setTimeout(() => void refresh(), 3600000);
      }
    };
    void refresh();
    return () => { active = false; clearTimeout(timer); };
  }, [store, currency, token, revision]);
  return {state: result?.owner === store ? result : undefined, token, refreshing, refresh: () => reload(n => n + 1)};
}
