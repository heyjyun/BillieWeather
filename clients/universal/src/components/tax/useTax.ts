// Loads the Tax snapshot for the native Tax pages: the device cache first (per account and year, see
// services/tax/cache.ts), then the server when signed in and online. Offline, the cached snapshot stays on
// screen with its "last updated" time and every write is refused before it is attempted. A stale revision
// (409) reloads the latest snapshot instead of overwriting.
import { useCallback, useEffect, useRef, useState } from "react";
import { useAccount } from "../../hooks/useAccount";
import { useFinance } from "../../hooks/useFinance";
import { useI18n } from "../../i18n";
import { fetchTaxSnapshot, TaxApiError, type TaxApiErrorCode, type TaxContext } from "../../services/tax/api";
import { TaxCache } from "../../services/tax/cache";
import type { TaxSnapshot } from "../../services/tax/snapshot";

// The selected year and taxpayer, shared by the Tax pages for this account while the app is open (never stored).
let selection: { owner: string | null; year: number | null; subject: string | null } = { owner: null, year: null, subject: null };

export type TaxNotice = "saved" | "conflict" | "writes_offline" | TaxApiErrorCode | null;

export interface TaxState {
  snapshot: TaxSnapshot | null;
  savedAt: string | null;
  /** Signed in and the server answered (or is expected to): writes and Billie are possible. */
  online: boolean;
  loading: boolean;
  /** Why loading failed (shown only when there is nothing to display). */
  error: TaxApiErrorCode | null;
  notice: TaxNotice;
  setNotice: (notice: TaxNotice) => void;
  context: TaxContext;
  selectYear: (year: number) => void;
  selectSubject: (subject: string) => void;
  refresh: () => void;
  token: () => string | null;
  /** Runs one write with the shown revision; returns true when saved. Errors other than conflict are rethrown as notices. */
  write: (run: (token: string, context: TaxContext, revision: number) => Promise<TaxSnapshot>) => Promise<boolean>;
  /** Replaces the snapshot after a write made elsewhere (Billie's confirmation) by reloading it. */
  reload: () => Promise<void>;
}

export function useTax(): TaxState {
  const { offline, getToken } = useAccount();
  const { store, ownerKey } = useFinance();
  const { locale } = useI18n();
  const owner = ownerKey ?? null;
  if (selection.owner !== owner) selection = { owner, year: null, subject: null };
  const [year, setYear] = useState<number | null>(selection.year);
  const [subject, setSubject] = useState<string | null>(selection.subject);
  const [snapshot, setSnapshot] = useState<TaxSnapshot | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<TaxApiErrorCode | null>(null);
  const [notice, setNotice] = useState<TaxNotice>(null);
  const [unreachable, setUnreachable] = useState(false);
  const [generation, setGeneration] = useState(0);
  // The token is read when needed; its getter's identity must not re-run loading (it can change on every render).
  const tokenGetter = useRef(getToken);
  tokenGetter.current = getToken;
  const signedIn = !!getToken?.();
  const token = useCallback(() => (offline ? null : tokenGetter.current?.() ?? null), [offline]);
  const online = !offline && !unreachable && signedIn;
  const sql = store?.sql ?? null;
  const cache = useRef<TaxCache | null>(null);
  cache.current = sql && owner ? new TaxCache(sql, owner) : null;
  const context: TaxContext = { year: year ?? snapshot?.year ?? null, subject: subject ?? snapshot?.subject.id ?? null, locale };

  const accept = useCallback(async (next: TaxSnapshot) => {
    const at = new Date().toISOString();
    setSnapshot(next);
    setSavedAt(at);
    setError(null);
    setUnreachable(false);
    await cache.current?.save(next, at).catch(() => undefined); // the cache is a convenience; a failed save never blocks the page
  }, []);

  useEffect(() => {
    let active = true;
    setLoading(true);
    (async () => {
      const cached = await cache.current?.load(year).catch(() => null) ?? null;
      if (!active) return;
      if (cached && (!subject || cached.snapshot.subject.id === subject)) {
        setSnapshot(cached.snapshot);
        setSavedAt(cached.savedAt);
      }
      const bearer = offline ? null : tokenGetter.current?.() ?? null;
      if (!bearer) {
        if (!cached) setError("offline");
        setLoading(false);
        return;
      }
      try {
        const fresh = await fetchTaxSnapshot(bearer, { year, subject, locale });
        if (active) await accept(fresh);
      } catch (reason) {
        if (!active) return;
        const code = reason instanceof TaxApiError ? reason.code : "unknown";
        if (code === "offline") setUnreachable(true);
        if (!cached) setError(code);
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, [year, subject, locale, offline, signedIn, owner, sql, generation, accept]);

  const reload = useCallback(async () => {
    const bearer = token();
    if (!bearer) return;
    try {
      await accept(await fetchTaxSnapshot(bearer, { year: context.year, subject: context.subject, locale }));
    } catch (reason) {
      setNotice(reason instanceof TaxApiError ? reason.code : "unknown");
    }
  }, [token, accept, context.year, context.subject, locale]);

  const write: TaxState["write"] = async (run) => {
    const bearer = token();
    if (!bearer || !snapshot || !online) {
      setNotice("writes_offline");
      return false;
    }
    try {
      await accept(await run(bearer, context, snapshot.revision));
      setNotice("saved");
      return true;
    } catch (reason) {
      const code = reason instanceof TaxApiError ? reason.code : "unknown";
      if (code === "conflict") await reload();
      if (code === "offline") setUnreachable(true);
      if (code === "confirmation_required") throw reason;
      setNotice(code === "conflict" ? "conflict" : code === "offline" ? "writes_offline" : code);
      return false;
    }
  };

  return {
    snapshot, savedAt, online, loading, error, notice, setNotice, context, token, write, reload,
    selectYear: (next) => { selection = { ...selection, year: next }; setYear(next); setNotice(null); },
    selectSubject: (next) => { selection = { ...selection, subject: next }; setSubject(next); setNotice(null); },
    refresh: () => { setNotice(null); setGeneration((value) => value + 1); },
  };
}
