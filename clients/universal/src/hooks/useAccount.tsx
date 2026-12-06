// Validate a saved token before opening its book. An already verified book can keep working offline.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import interaction from "../../../../packages/design-tokens/src/interaction.json";
import { AccountError, fetchAccount, isNetworkFailure, signIn as apiSignIn, signInWithGoogle as apiSignInWithGoogle, signOutOthers as apiSignOutOthers, updateAccount, type Account, type AccountPreferences } from "../services/account";
import { cacheAccount, clearSession, loadToken, resetDeveloperAiSwitches, saveToken } from "../services/session";
import { clearRemembered, loadMeta, loadRemembered, MAX_DEVICE_ACCOUNTS, saveMeta, saveRemembered, type DeviceAccountMeta } from "../services/deviceAccounts";
import { finishSignOuts, retrySignOuts, revokeToken } from "../services/signOut";
import { isLocale, useI18n, type Locale } from "../i18n";

type Status = "loading" | "unverified" | "signedOut" | "signedIn";

/** One account remembered on this device (Multi-Account). `current` is the one the app is showing. */
export interface DeviceAccount extends DeviceAccountMeta { current: boolean }

interface AccountContextValue {
  status: Status;
  account: Account | null;
  offline: boolean;
  /** Why the server can't be reached while signed in from the cached session: no network, or the server isn't answering. */
  offlineReason: "offline" | "unreachable" | null;
  /** True while reconnect() is checking the server. */
  reconnecting: boolean;
  /** Checks the server again now (the Retry button); local data stays open whatever the outcome. */
  reconnect: () => Promise<void>;
  signIn: (email: string, password: string) => Promise<void>;
  /** Passwordless "Sign in with Google": exchanges the identity service's single-use assertion for a session. */
  signInWithGoogle: (assertion: string) => Promise<void>;
  signOut: () => Promise<void>;
  /** Signs every other app and browser out of this account. Returns how many sessions ended. */
  signOutOthers: () => Promise<number>;
  savePreferences: (preferences: AccountPreferences) => Promise<void>;
  /** The sign-in token, for the website-data download. Never shown or logged. */
  getToken: () => string | null;
  /** Called when the server says the token is no longer valid. */
  expire: () => Promise<void>;
  /** Every account remembered on this device, current first. Holds no secrets. */
  accounts: DeviceAccount[];
  /** True while another remembered account is being validated and opened. */
  switching: boolean;
  /** True while the sign-in page is shown to add another account (the current session stays untouched). */
  adding: boolean;
  /** No room for another account (limit 10). */
  accountsFull: boolean;
  /** Switches to a remembered account after the server confirms its session. Rejects (and stays on the current account) on 401 or no connection. */
  switchAccount: (key: string) => Promise<void>;
  /** Shows the sign-in page for another account (with `email` filled in to sign a listed account in again). False (and nothing changes) when the limit is reached. */
  beginAddAccount: (email?: string) => boolean;
  /** Email to prefill while `adding` (re-authenticating a signed-out account). */
  addEmail: string | null;
  cancelAddAccount: () => void;
  /** Takes an account off this device: ends its session on the server. For the current account this is the same as signing out. */
  removeAccount: (key: string) => Promise<void>;
  /** Ends every session of this device and clears every remembered token. */
  signOutAll: () => Promise<void>;
  /** Checks the remembered accounts against the server (menu open, chooser, Manage accounts). No polling. */
  refreshAccounts: () => Promise<void>;
}

const AccountContext = createContext<AccountContextValue | null>(null);
export const identityOf = (account: Account | null) => account ? account.ownerId ? `id:${account.ownerId}` : `email:${account.email.trim().toLowerCase()}` : null;

export function AccountProvider({ children }: { children: ReactNode }) {
  const { locale, setLocale } = useI18n();
  const [status, setStatus] = useState<Status>("loading");
  const [account, setAccount] = useState<Account | null>(null);
  const [showLoginToast, setShowLoginToast] = useState(false);
  const [offlineReason, setOfflineReason] = useState<"offline" | "unreachable" | null>(null);
  const offline = offlineReason !== null;
  const setOffline = useCallback((value: boolean | "offline" | "unreachable") => {
    setOfflineReason(value === false ? null : value === "offline" ? "offline" : "unreachable");
  }, []);
  const [reconnecting, setReconnecting] = useState(false);
  const verifyRef = useRef<((saved: string) => Promise<void>) | null>(null);
  const token = useRef<string | null>(null);
  // Keychain and cached account writes can be interrupted independently. Until the server binds
  // this token to an identity, cached local data may be opened offline but must not sync or upload.
  const tokenOwner = useRef<string | null>(null);

  // Multi-Account: the secrets live in `tokens` (and the keychain `accounts` entry), the display data in `meta`
  // (localStorage). `epoch` is bumped by every action that changes who is signed in, so a late response about
  // another account can tell it is stale and does nothing.
  const vault = useRef({ tokens: new Map<string, string>(), meta: new Map<string, DeviceAccountMeta>(loadMeta().map((item) => [item.key, item])), chain: Promise.resolve(), epoch: 0, switching: false, unreadable: false });
  const [stored, setStored] = useState<DeviceAccountMeta[]>(() => [...vault.current.meta.values()]);
  const [adding, setAdding] = useState(false);
  const [switching, setSwitching] = useState(false);

  /** Publishes `meta` and, unless `secrets` is false, writes the remembered tokens (in order, one at a time). */
  const commit = useCallback((secrets = true) => {
    const v = vault.current;
    // If the keychain list could not be read, nothing is overwritten and nothing is marked signed out: the entry may be intact.
    if (!v.unreadable) for (const [key, item] of v.meta) v.meta.set(key, { ...item, status: v.tokens.has(key) ? "signedIn" : "signedOut" });
    const list = [...v.meta.values()];
    saveMeta(list);
    setStored(list);
    if (secrets && !v.unreadable) {
      const remembered = [...v.tokens].map(([key, value]) => ({ key, token: value }));
      v.chain = v.chain.then(() => saveRemembered(remembered)).catch(() => undefined);
    }
  }, []);

  /** Records the signed-in account and its token. The same account's older token is ended (no duplicates); other accounts stay. */
  const remember = useCallback((next: Account, saved: string) => {
    const v = vault.current;
    const key = identityOf(next);
    if (!key) return;
    for (const [other, value] of [...v.tokens]) if (value === saved && other !== key) { v.tokens.delete(other); v.meta.delete(other); }
    const old = v.tokens.get(key);
    if (old && old !== saved) void revokeToken(old);
    v.tokens.set(key, saved);
    v.meta.set(key, { key, email: next.email, nickname: next.nickname, lastUsed: Date.now(), status: "signedIn" });
    commit();
  }, [commit]);

  const adopt = useCallback((next: Account) => {
    setAccount(next);
    cacheAccount(next);
    if (isLocale(next.locale)) setLocale(next.locale);
    const v = vault.current;
    const key = identityOf(next);
    const known = key ? v.meta.get(key) : undefined;
    if (key && known && (known.email !== next.email || known.nickname !== next.nickname)) {
      v.meta.set(key, { ...known, email: next.email, nickname: next.nickname });
      commit(false);
    }
  }, [setLocale, commit]);

  /** The active session is over (signed out, expired, or removed): back to the chooser; remembered accounts are kept. */
  const endSession = useCallback(async () => {
    vault.current.epoch += 1;
    token.current = null;
    tokenOwner.current = null;
    await clearSession().catch(() => undefined);
    setShowLoginToast(false);
    setAccount(null);
    setAdding(false);
    setStatus("signedOut");
  }, []);

  /** The server no longer accepts the active token: it is dropped, and the account stays listed as signed out. */
  const forget = useCallback(async () => {
    const v = vault.current;
    for (const [key, value] of [...v.tokens]) if (value === token.current) v.tokens.delete(key);
    commit();
    await endSession();
  }, [commit, endSession]);

  useEffect(() => {
    let cancelled = false;
    let verifying: Promise<void> | undefined;
    let verifyingToken: string | undefined;
    const check = async (saved: string) => {
      try {
        const fresh = await fetchAccount(saved);
        if (cancelled || token.current !== saved) return;
        tokenOwner.current = identityOf(fresh);
        adopt(fresh);
        remember(fresh, saved);
        setOffline(false);
        setStatus("signedIn");
      } catch (error) {
        if (cancelled || token.current !== saved) return;
        if (error instanceof AccountError && error.code === "unauthorized") return forget();
        // A running verified account keeps local access during an outage. A cold start stays locked.
        setOffline(error instanceof AccountError && error.code === "offline" ? "offline" : "unreachable");
        if (!tokenOwner.current) setStatus("unverified");
      }
    };
    const verify = (saved: string) => {
      if (verifying && verifyingToken === saved) return verifying;
      verifyingToken = saved;
      verifying = check(saved).finally(() => { if (verifyingToken === saved) verifying = undefined; });
      return verifying;
    };
    (async () => {
      const remembered = await loadRemembered().catch(() => null);
      vault.current.unreadable = remembered === null;
      const saved = await loadToken().catch(() => null);
      if (cancelled) return;
      // Migration: an install that only has the `session` entry is seeded into the list once it is verified (see `check`).
      for (const item of remembered ?? []) if (!vault.current.tokens.has(item.key)) vault.current.tokens.set(item.key, item.token);
      commit(false);
      if (!saved) return setStatus("signedOut");
      if (token.current !== saved) tokenOwner.current = null;
      token.current = saved;
      await verify(saved);
    })();
    verifyRef.current = verify;
    void finishSignOuts();
    const stopRetrying = retrySignOuts();
    const reconnect = () => { void finishSignOuts(); if (token.current) void verify(token.current); };
    window.addEventListener("online", reconnect);
    return () => { cancelled = true; verifyRef.current = null; stopRetrying(); window.removeEventListener("online", reconnect); };
  }, [adopt, forget, setOffline, remember, commit]);

  const reconnect = useCallback(async () => {
    const saved = token.current;
    if (!saved || !verifyRef.current) return;
    setReconnecting(true);
    try {
      await verifyRef.current(saved);
    } finally {
      setReconnecting(false);
    }
  }, []);

  const authenticate = useCallback(async (email: string | null, obtain: () => ReturnType<typeof apiSignIn>) => {
    let result;
    try {
      result = await obtain();
    } catch (error) {
      if (email !== null && error instanceof AccountError && (isNetworkFailure(error.code) || error.code === "server_error")) {
        const saved = await loadToken().catch(() => null);
        const fresh = saved && await fetchAccount(saved).catch(() => null);
        if (fresh && fresh.email.trim().toLowerCase() === email.trim().toLowerCase()) {
          token.current = saved;
          tokenOwner.current = identityOf(fresh);
          adopt(fresh);
          setOffline(false);
          setStatus("signedIn");
          return;
        }
      }
      throw error;
    }
    const previous = token.current;
    const previousOwner = tokenOwner.current;
    const key = identityOf(result.account);
    const v = vault.current;
    if (key && !v.meta.has(key)) {
      // Make room by dropping accounts that are only listed as signed out; a full list of live accounts refuses a new one.
      for (const [other, item] of [...v.meta].sort((a, b) => a[1].lastUsed - b[1].lastUsed)) {
        if (v.meta.size < MAX_DEVICE_ACCOUNTS) break;
        if (!v.tokens.has(other) && item.key !== previousOwner) v.meta.delete(other);
      }
      if (v.meta.size >= MAX_DEVICE_ACCOUNTS) {
        await revokeToken(result.token);
        throw new AccountError("invalid", "account_limit");
      }
    }
    try {
      await saveToken(result.token);
    } catch (error) {
      await revokeToken(result.token); // this device could not keep it, so nobody should be able to use it
      throw error;
    }
    v.epoch += 1;
    token.current = result.token;
    if (previous && previous !== result.token) {
      // The same account signing in again replaces its older token. A different account's token is kept as a remembered account.
      if (previousOwner && previousOwner !== key) {
        if (!v.tokens.has(previousOwner)) v.tokens.set(previousOwner, previous);
      } else if (v.tokens.get(key ?? "") !== previous) void revokeToken(previous);
    }
    void finishSignOuts();
    tokenOwner.current = identityOf(result.account);
    setAdding(false);
    setOffline(false);
    if (isLocale(result.account.locale)) {
      adopt(result.account);
    } else {
      // No language saved on the account yet: keep the one chosen on this screen.
      adopt({ ...result.account, locale });
      updateAccount(result.token, { locale }).then((next) => {
        if (token.current === result.token && tokenOwner.current === identityOf(next)) adopt(next);
      }).catch(() => undefined);
    }
    remember(result.account, result.token);
    setStatus("signedIn");
  }, [adopt, locale, remember]);

  const pendingLogin = useRef<Promise<void> | null>(null);
  const signIn = useCallback((email: string, password: string) => {
    if (pendingLogin.current) return pendingLogin.current;
    pendingLogin.current = authenticate(email, () => apiSignIn(email, password))
      .then(() => setShowLoginToast(true))
      .finally(() => { pendingLogin.current = null; });
    return pendingLogin.current;
  }, [authenticate]);

  const signInWithGoogle = useCallback((assertion: string) => {
    if (pendingLogin.current) return pendingLogin.current;
    // No offline fallback: the assertion is single use and names no saved session.
    pendingLogin.current = authenticate(null, () => apiSignInWithGoogle(assertion))
      .then(() => setShowLoginToast(true))
      .finally(() => { pendingLogin.current = null; });
    return pendingLogin.current;
  }, [authenticate]);

  // Signing out of the current account only: its session is revoked and it leaves the list; the chooser then
  // offers the other remembered accounts. Nobody is signed in automatically.
  const signOut = useCallback(async () => {
    const saved = token.current;
    const v = vault.current;
    const own = tokenOwner.current ?? identityOf(account);
    for (const [key, value] of [...v.tokens]) if (value === saved || key === own) { v.tokens.delete(key); v.meta.delete(key); }
    if (own) v.meta.delete(own);
    commit();
    await endSession();
    if (saved) await revokeToken(saved);
  }, [account, commit, endSession]);

  const signOutAll = useCallback(async () => {
    const v = vault.current;
    const all = new Set([...v.tokens.values(), ...(token.current ? [token.current] : [])]);
    v.tokens.clear();
    v.meta.clear();
    commit();
    await v.chain;
    await clearRemembered().catch(() => undefined);
    await endSession();
    await Promise.all([...all].map((saved) => revokeToken(saved)));
  }, [commit, endSession]);

  const removeAccount = useCallback(async (key: string) => {
    const v = vault.current;
    if (key === (tokenOwner.current ?? identityOf(account)) && status === "signedIn") return signOut();
    const saved = v.tokens.get(key);
    v.tokens.delete(key);
    v.meta.delete(key);
    commit();
    if (saved) await revokeToken(saved);
  }, [account, status, signOut, commit]);

  const refreshAccounts = useCallback(async () => {
    const v = vault.current;
    const current = tokenOwner.current;
    await Promise.all([...v.tokens].filter(([key]) => key !== current).map(async ([key, saved]) => {
      try {
        const fresh = await fetchAccount(saved);
        if (v.tokens.get(key) !== saved) return;
        v.meta.set(key, { key, email: fresh.email, nickname: fresh.nickname, lastUsed: v.meta.get(key)?.lastUsed ?? 0, status: "signedIn" });
      } catch (error) {
        if (v.tokens.get(key) === saved && error instanceof AccountError && error.code === "unauthorized") v.tokens.delete(key);
      }
    }));
    commit();
  }, [commit]);

  const switchAccount = useCallback(async (key: string) => {
    const v = vault.current;
    const target = v.tokens.get(key);
    if (!target) throw new AccountError("unauthorized");
    if (v.switching) return;
    if (status === "signedIn" && key === tokenOwner.current && !adding) return;
    v.switching = true;
    setSwitching(true);
    const epoch = v.epoch;
    try {
      let fresh: Account;
      try {
        fresh = await fetchAccount(target);
      } catch (error) {
        if (error instanceof AccountError && error.code === "unauthorized" && v.tokens.get(key) === target) { v.tokens.delete(key); commit(); }
        throw error;
      }
      // Anything that changed who is signed in while this request was out (another switch, sign-out) wins.
      if (v.epoch !== epoch || v.tokens.get(key) !== target) return;
      await saveToken(target); // the active `session` entry; also bumps the session epoch for cached results
      resetDeveloperAiSwitches();
      v.epoch += 1;
      const previous = token.current;
      if (previous && previous !== target && tokenOwner.current && !v.tokens.has(tokenOwner.current)) v.tokens.set(tokenOwner.current, previous);
      token.current = target;
      tokenOwner.current = identityOf(fresh);
      const actual = identityOf(fresh);
      if (actual && actual !== key) { v.tokens.delete(key); v.meta.delete(key); }
      remember(fresh, target);
      adopt(fresh);
      setOffline(false);
      setAdding(false);
      setShowLoginToast(false);
      setStatus("signedIn");
    } finally {
      v.switching = false;
      setSwitching(false);
    }
  }, [status, adding, commit, remember, adopt, setOffline]);

  const [addEmail, setAddEmail] = useState<string | null>(null);
  const beginAddAccount = useCallback((email?: string) => {
    if (!email && vault.current.meta.size >= MAX_DEVICE_ACCOUNTS) return false;
    setAddEmail(email ?? null);
    setAdding(true);
    return true;
  }, []);
  const cancelAddAccount = useCallback(() => { setAdding(false); setAddEmail(null); }, []);

  const signOutOthers = useCallback(async () => {
    const saved = token.current;
    if (!saved || tokenOwner.current !== identityOf(account)) throw new AccountError("unauthorized");
    try {
      return await apiSignOutOthers(saved);
    } catch (error) {
      if (token.current === saved && error instanceof AccountError && error.code === "unauthorized") await forget();
      throw error;
    }
  }, [account, forget]);

  const savePreferences = useCallback(async (preferences: AccountPreferences) => {
    const saved = token.current;
    if (!saved || tokenOwner.current !== identityOf(account)) throw new AccountError("unauthorized");
    try {
      const next = await updateAccount(saved, preferences);
      if (token.current !== saved || tokenOwner.current !== identityOf(next)) return;
      adopt(next);
      setOffline(false);
    } catch (error) {
      if (token.current !== saved) return;
      if (error instanceof AccountError && error.code === "unauthorized") await forget();
      if (error instanceof AccountError && isNetworkFailure(error.code)) setOffline(error.code === "offline" ? "offline" : "unreachable");
      throw error;
    }
  }, [adopt, forget, account, setOffline]);

  const getToken = useCallback(() => tokenOwner.current !== null && tokenOwner.current === identityOf(account) ? token.current : null, [account]);
  const currentKey = status === "signedIn" ? identityOf(account) : null;
  const accounts = useMemo<DeviceAccount[]>(() => stored.map((item) => ({ ...item, current: item.key === currentKey }))
    .sort((a, b) => Number(b.current) - Number(a.current) || b.lastUsed - a.lastUsed), [stored, currentKey]);
  const accountsFull = stored.length >= MAX_DEVICE_ACCOUNTS;
  const value = useMemo(() => ({ status, account, offline, offlineReason, reconnecting, reconnect, signIn, signInWithGoogle, signOut, signOutOthers, savePreferences, getToken, expire: forget,
    accounts, switching, adding, addEmail, accountsFull, switchAccount, beginAddAccount, cancelAddAccount, removeAccount, signOutAll, refreshAccounts }),
    [status, account, offline, offlineReason, reconnecting, reconnect, signIn, signInWithGoogle, signOut, signOutOthers, savePreferences, getToken, forget,
      accounts, switching, adding, addEmail, accountsFull, switchAccount, beginAddAccount, cancelAddAccount, removeAccount, signOutAll, refreshAccounts]);
  return <AccountContext.Provider value={value}>
    {children}
    {showLoginToast && status === "signedIn" && <div className="bw-login-toast" role="status" onAnimationEnd={() => setShowLoginToast(false)}>
      {interaction.messages[locale].signedIn}
    </div>}
  </AccountContext.Provider>;
}

export function useAccount(): AccountContextValue {
  const value = useContext(AccountContext);
  if (!value) throw new Error("useAccount must be used inside AccountProvider");
  return value;
}

export type { Locale };
