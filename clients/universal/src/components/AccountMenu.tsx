// Google-style account selector at the bottom of the sidebar (docs/architecture/multi-account.md §4).
// Collapsed: avatar initial, name, optional email, chevron. Expanded: "Switch account" + "Account actions".
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { displayName, useAccountsCopy } from "../i18n/accounts";
import { interpolate } from "../i18n";
import { useAccount, type DeviceAccount } from "../hooks/useAccount";
import { AccountError, isNetworkFailure } from "../services/account";
import { MAX_DEVICE_ACCOUNTS } from "../services/deviceAccounts";

export const avatarInitial = (name: string): string => Array.from(name.trim())[0]?.toUpperCase() ?? "?";

export function AccountMenu({ openManage }: { openManage: () => void }) {
  const { account, accounts, switching, switchAccount, beginAddAccount, signOut, signOutAll, refreshAccounts } = useAccount();
  const t = useAccountsCopy();
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [placement, setPlacement] = useState<{ left: number; bottom?: number; top?: number; minWidth: number }>({ left: 0, bottom: 0, minWidth: 240 });
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const items = useRef<Array<HTMLButtonElement | null>>([]);

  const close = (restoreFocus = false) => { setOpen(false); setProblem(null); if (restoreFocus) trigger.current?.focus(); };
  useEffect(() => {
    if (!open) return;
    const outside = (event: MouseEvent | TouchEvent) => { if (root.current && !root.current.contains(event.target as Node)) close(); };
    document.addEventListener("mousedown", outside);
    document.addEventListener("touchstart", outside);
    return () => { document.removeEventListener("mousedown", outside); document.removeEventListener("touchstart", outside); };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    items.current[Math.max(0, accounts.findIndex((item) => item.current))]?.focus();
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!account) return null;
  const name = displayName(account);

  function show() {
    const rect = trigger.current?.getBoundingClientRect();
    if (rect) {
      // The sidebar bottom normally has no room below: open upward unless there is more room below than above.
      const below = window.innerHeight - rect.bottom;
      const up = rect.top >= below || rect.top > 360;
      setPlacement({ left: Math.max(8, rect.left), minWidth: Math.max(240, rect.width), ...(up ? { bottom: window.innerHeight - rect.top + 6 } : { top: rect.bottom + 6 }) });
    }
    setOpen(true);
    void refreshAccounts();
  }

  const actionCount = 4;
  const total = accounts.length + actionCount;
  const move = (event: KeyboardEvent, index: number) => {
    const focus = (next: number) => { event.preventDefault(); items.current[(next + total) % total]?.focus(); };
    if (event.key === "ArrowDown") focus(index + 1);
    else if (event.key === "ArrowUp") focus(index - 1);
    else if (event.key === "Home") focus(0);
    else if (event.key === "End") focus(total - 1);
    else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(true); }
    else if (event.key === "Tab") close();
  };

  async function choose(target: DeviceAccount) {
    if (target.current) return close(true);
    if (target.status === "signedOut") {
      // Signed out here: the sign-in page opens with its email filled in; the other accounts stay untouched.
      beginAddAccount(target.email);
      return close();
    }
    setProblem(null);
    setPending(target.key);
    try {
      await switchAccount(target.key);
      close();
    } catch (error) {
      if (error instanceof AccountError && error.code === "unauthorized") setProblem(interpolate(t.expired, { name: displayName(target) }));
      else if (error instanceof AccountError && isNetworkFailure(error.code)) setProblem(interpolate(t.offline, { name }));
      else setProblem(interpolate(t.offline, { name }));
    } finally {
      setPending(null);
    }
  }

  const run = (action: () => unknown) => { close(); void action(); };
  const add = () => {
    if (beginAddAccount()) close();
    else setProblem(interpolate(t.limitReached, { max: MAX_DEVICE_ACCOUNTS }));
  };
  let index = -1;
  const slot = (position: number) => (node: HTMLButtonElement | null) => { items.current[position] = node; };

  return (
    <div className="bw-account-menu" ref={root}>
      <button ref={trigger} type="button" className="bw-nav-user" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} aria-label={`${t.menuLabel}: ${name}`}
        onClick={() => (open ? close() : show())}
        onKeyDown={(event) => { if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); if (!open) show(); } else if (event.key === "Escape" && open) close(true); }}>
        <span className="bw-avatar" aria-hidden="true">{avatarInitial(name)}</span>
        <span className="bw-nav-user-text"><strong>{name}</strong>{account.nickname && <small>{account.email}</small>}</span>
        <svg className="bw-nav-user-chevron" viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="m7 10 5 5 5-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      {open && (
        <div id={id} role="menu" aria-label={t.menuLabel} className="bw-account-popover" style={{ position: "fixed", ...placement }} aria-busy={switching || undefined}>
          <div role="group" aria-label={t.switchSection}>
            <p className="bw-account-heading" aria-hidden="true">{t.switchSection}</p>
            {accounts.map((item) => {
              index += 1;
              const label = displayName(item);
              return (
                <button key={item.key} ref={slot(index)} type="button" role="menuitemradio" aria-checked={item.current} tabIndex={-1} className="bw-account-item" disabled={pending !== null && pending !== item.key}
                  onKeyDown={(event) => move(event, accounts.indexOf(item))} onClick={() => void choose(item)}>
                  <span className="bw-avatar" aria-hidden="true">{avatarInitial(label)}</span>
                  <span className="bw-account-item-text"><strong>{label}</strong>
                    <small>{pending === item.key ? t.switching : item.status === "signedOut" ? t.signedOut : item.nickname ? item.email : item.current ? t.current : ""}</small></span>
                  {item.current && <span className="bw-account-check" aria-hidden="true">✓</span>}
                </button>
              );
            })}
          </div>
          <div role="group" aria-label={t.actionsSection} className="bw-account-actions-group">
            <p className="bw-account-heading" aria-hidden="true">{t.actionsSection}</p>
            {([[t.addAccount, add], [t.manageAccounts, () => run(openManage)], [t.signOutCurrent, () => run(signOut)], [t.signOutAll, () => run(signOutAll)]] as const).map(([label, action]) => {
              index += 1;
              const position = index;
              return <button key={label} ref={slot(position)} type="button" role="menuitem" tabIndex={-1} className="bw-account-item bw-account-action" onKeyDown={(event) => move(event, position)} onClick={action}>{label}</button>;
            })}
          </div>
          {problem && <p className="bw-account-problem" role="alert">{problem}</p>}
        </div>
      )}
    </div>
  );
}
