// Settings › Features & Sidebar › AI Connections in the apps. The server is authoritative: it enforces
// the switch for every AI request and resolves concurrent changes with a revision. The app shows the
// last state it saw (cached per account, never a credential) so the sidebar is right offline, refreshes
// when the window comes back, when the connection returns and every minute, and changes the switch only
// while online. A change made on another device that this app has not seen yet is refused by the
// server and shown here instead of being overwritten.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { fetchAiStatus, writeAiConnections, type AiFeatureState } from "../services/aiStatus";

export type AiFeatureStatus = "loading" | "ready" | "saving" | "stale" | "failed" | "offline" | "unsupported";

export interface AiFeatureValue {
  /** Whether AI Connections is on for the account (false until known). */
  enabled: boolean;
  status: AiFeatureStatus;
  /** Turns it on or off. Resolves to whether the change was saved. */
  setEnabled: (enabled: boolean) => Promise<boolean>;
  refresh: () => void;
}

const DEFAULT: AiFeatureValue = { enabled: false, status: "unsupported", setEnabled: async () => false, refresh: () => {} };
const AiFeatureContext = createContext<AiFeatureValue>(DEFAULT);
const REFRESH_MS = 60_000;

export const aiFeatureCacheKey = (accountId: string) => `billie.aiConnections.v1:${accountId}`;

function readCache(accountId: string | null): AiFeatureState | null {
  if (!accountId) return null;
  try {
    const raw = JSON.parse(localStorage.getItem(aiFeatureCacheKey(accountId)) ?? "null") as unknown;
    if (raw && typeof raw === "object" && typeof (raw as AiFeatureState).enabled === "boolean" && Number.isSafeInteger((raw as AiFeatureState).revision)) return raw as AiFeatureState;
  } catch { /* unreadable cache: start from the server */ }
  return null;
}

function writeCache(accountId: string | null, state: AiFeatureState) {
  if (!accountId) return;
  try { localStorage.setItem(aiFeatureCacheKey(accountId), JSON.stringify(state)); } catch { /* storage full or blocked: memory only */ }
}

export function AiFeatureProvider({ accountId, getToken, offline, load = fetchAiStatus, write = writeAiConnections, children }: {
  accountId: string | null; getToken?: () => string | null; offline: boolean;
  load?: typeof fetchAiStatus; write?: typeof writeAiConnections; children: ReactNode;
}) {
  const [state, setState] = useState<AiFeatureState | null>(() => readCache(accountId));
  const [status, setStatus] = useState<AiFeatureStatus>(() => (offline ? "offline" : "loading"));
  const latest = useRef(state);
  latest.current = state;
  const busy = useRef(false);

  const apply = useCallback((next: AiFeatureState) => {
    // Never go back to an older revision than one already seen (an old response arriving late).
    if (latest.current && next.revision < latest.current.revision) return;
    latest.current = next;
    setState(next);
    writeCache(accountId, next);
  }, [accountId]);

  const refresh = useCallback(() => {
    const token = offline ? null : getToken?.() ?? null;
    if (!token) {
      setStatus("offline");
      return;
    }
    void load(token).then((result) => {
      if (busy.current) return;
      if (!result) return setStatus(latest.current ? "offline" : "failed");
      if (!result.feature) return setStatus("unsupported");
      apply(result.feature);
      setStatus("ready");
    });
  }, [offline, getToken, load, apply]);

  useEffect(() => {
    refresh();
    const timer = window.setInterval(refresh, REFRESH_MS);
    const onVisible = () => { if (document.visibilityState === "visible") refresh(); };
    window.addEventListener("online", refresh);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("online", refresh);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  const setEnabled = useCallback(async (enabled: boolean) => {
    const token = offline ? null : getToken?.() ?? null;
    const current = latest.current;
    if (!token || !current) {
      setStatus(token ? "failed" : "offline");
      return false;
    }
    busy.current = true;
    setStatus("saving");
    try {
      const result = await write(token, enabled, current.revision);
      if (result.ok) {
        apply(result.feature);
        setStatus("ready");
        return true;
      }
      if (result.reason === "stale") {
        apply(result.feature);
        setStatus("stale");
      } else {
        setStatus("failed");
      }
      return false;
    } finally {
      busy.current = false;
    }
  }, [offline, getToken, write, apply]);

  const value = useMemo<AiFeatureValue>(() => ({ enabled: state?.enabled === true, status, setEnabled, refresh }), [state, status, setEnabled, refresh]);
  return <AiFeatureContext.Provider value={value}>{children}</AiFeatureContext.Provider>;
}

export const useAiFeature = () => useContext(AiFeatureContext);
