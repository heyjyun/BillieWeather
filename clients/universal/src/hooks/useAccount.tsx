// Validate a saved token before opening its book. An already verified book can keep working offline.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import interaction from "../../../../packages/design-tokens/src/interaction.json";
import { AccountError, fetchAccount, isNetworkFailure, signIn as apiSignIn, signInWithGoogle as apiSignInWithGoogle, signOutOthers as apiSignOutOthers, updateAccount, type Account, type AccountPreferences } from "../services/account";
import { cacheAccount, clearSession, loadToken, saveToken } from "../services/session";
import { finishSignOuts, retrySignOuts, revokeToken } from "../services/signOut";
import { isLocale, useI18n, type Locale } from "../i18n";

type Status = "loading" | "unverified" | "signedOut" | "signedIn";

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
  signIn: (email: string, password: string, otp?: string) => Promise<void>;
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
}

const AccountContext = createContext<AccountContextValue | null>(null);
const identityOf = (account: Account | null) => account ? account.ownerId ? `id:${account.ownerId}` : `email:${account.email.trim().toLowerCase()}` : null;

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

  const adopt = useCallback((next: Account) => {
    setAccount(next);
    cacheAccount(next);
    if (isLocale(next.locale)) setLocale(next.locale);
  }, [setLocale]);

  const forget = useCallback(async () => {
    token.current = null;
    tokenOwner.current = null;
    await clearSession().catch(() => undefined);
    setShowLoginToast(false);
    setAccount(null);
    setStatus("signedOut");
  }, []);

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
      const saved = await loadToken().catch(() => null);
      if (cancelled) return;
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
  }, [adopt, forget, setOffline]);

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
    try {
      await saveToken(result.token);
    } catch (error) {
      await revokeToken(result.token); // this device could not keep it, so nobody should be able to use it
      throw error;
    }
    token.current = result.token;
    if (previous && previous !== result.token) void revokeToken(previous);
    void finishSignOuts();
    tokenOwner.current = identityOf(result.account);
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
    setStatus("signedIn");
  }, [adopt, locale]);

  const pendingLogin = useRef<Promise<void> | null>(null);
  const signIn = useCallback((email: string, password: string, otp?: string) => {
    if (pendingLogin.current) return pendingLogin.current;
    pendingLogin.current = authenticate(email, () => apiSignIn(email, password, otp))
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

  const signOut = useCallback(async () => {
    const saved = token.current;
    await forget();
    if (saved) await revokeToken(saved);
  }, [forget]);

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
  const value = useMemo(() => ({ status, account, offline, offlineReason, reconnecting, reconnect, signIn, signInWithGoogle, signOut, signOutOthers, savePreferences, getToken, expire: forget }),
    [status, account, offline, offlineReason, reconnecting, reconnect, signIn, signInWithGoogle, signOut, signOutOthers, savePreferences, getToken, forget]);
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
