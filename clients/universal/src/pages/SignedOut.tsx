// What a signed-out person sees: the account chooser when this device remembers accounts, else Sign In
// (or Create Account in the app, no website detour). Also the "Add another account" page while someone is
// signed in (`adding`): the current session stays untouched, and Back returns to it.
// Unmounted once someone signs in, so signing out later always starts again at the chooser or Sign In.
import { useEffect, useState } from "react";
import { Login } from "./Login";
import { Register } from "./Register";
import { AsyncButton, InlineFeedback } from "../components/Interaction";
import { BrandMark } from "../components/BrandMark";
import { avatarInitial } from "../components/AccountMenu";
import { useAccount } from "../hooks/useAccount";
import { interpolate } from "../i18n";
import { displayName, useAccountsCopy } from "../i18n/accounts";
import { AccountError } from "../services/account";

type View = { page: "chooser" | "login" | "register"; email?: string };

export function SignedOut({ adding = false }: { adding?: boolean }) {
  const { accounts = [], account, addEmail, cancelAddAccount, switchAccount, refreshAccounts, switching } = useAccount();
  const t = useAccountsCopy();
  const [view, setView] = useState<View>(() => adding ? { page: "login", email: addEmail ?? undefined } : accounts.length ? { page: "chooser" } : { page: "login" });
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => { if (!adding) void refreshAccounts?.(); }, [adding, refreshAccounts]);

  if (adding) {
    return <Login key={view.email ?? ""} initialEmail={view.email} note={t.addHint}
      back={{ label: interpolate(t.backTo, { name: account ? displayName(account) : "" }), onClick: cancelAddAccount }} />;
  }
  if (view.page === "register") return <Register onBack={(email) => setView({ page: "login", email })} />;
  if (view.page === "chooser" && accounts.length) {
    return <main className="bw-login"><div className="bw-login-card bw-account-chooser">
      <div className="bw-login-top"><div className="bw-brand"><BrandMark /><span>BillieWeather</span></div></div>
      <h1>{t.chooserTitle}</h1>
      <p className="bw-muted">{t.chooserHint}</p>
      <ul className="bw-account-list">
        {accounts.map((item) => (
          <li key={item.key}>
            <button type="button" className="bw-account-item" disabled={switching}
              onClick={async () => {
                setProblem(null);
                if (item.status === "signedOut") return setView({ page: "login", email: item.email });
                try { await switchAccount(item.key); } catch (error) {
                  if (error instanceof AccountError && error.code === "unauthorized") setProblem(interpolate(t.expired, { name: displayName(item) }));
                  else setProblem(interpolate(t.offline, { name: displayName(item) }));
                }
              }}>
              <span className="bw-avatar" aria-hidden="true">{avatarInitial(displayName(item))}</span>
              <span className="bw-account-item-text"><strong>{displayName(item)}</strong><small>{item.status === "signedOut" ? t.signedOut : item.email}</small></span>
              <span className="bw-account-item-cta">{item.status === "signedOut" ? t.signInAgain : switching ? t.switching : ""}</span>
            </button>
          </li>
        ))}
      </ul>
      {problem && <InlineFeedback tone="error">{problem}</InlineFeedback>}
      <AsyncButton type="button" className="bw-button bw-button-outline" pending={false} loadingLabel={t.switching} onClick={() => setView({ page: "login" })}>{t.useAnother}</AsyncButton>
    </div></main>;
  }
  return <Login key={view.email ?? ""} initialEmail={view.email} onCreateAccount={() => setView({ page: "register" })}
    back={accounts.length ? { label: t.chooserTitle, onClick: () => setView({ page: "chooser" }) } : undefined} />;
}
