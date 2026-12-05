// The Dev app's device-local AI Connections switch (contract.ts developerAiSwitchKey). Saved in this
// device's localStorage only and never sent to the server. Always off in public builds: DEVELOPER_AI is
// replaced at build time, so there the hook is a constant `false`.
import { useCallback, useEffect, useState } from "react";
import { DEVELOPER_AI, developerAiLedgerEvent, developerAiLedgerKeyFor, developerAiSwitchKey } from "../../services/ai/contract";
import { SESSION_EVENT } from "../../services/session";

const EVENT = "billie:ai-route";

function read(): boolean {
  if (!DEVELOPER_AI) return false;
  try { return localStorage.getItem(developerAiSwitchKey) === "1"; } catch { return false; }
}

let nativeState: boolean | undefined;
let pending = Promise.resolve();
function syncNative(on: boolean) {
  if (!DEVELOPER_AI || nativeState === on) return;
  nativeState = on;
  pending = pending.then(async () => {
    if (on && nativeState !== on) return;
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("developer_ai_set_enabled", { enabled: on });
  }).catch(() => {
    nativeState = undefined;
    if (on && read()) {
      localStorage.removeItem(developerAiSwitchKey);
      window.dispatchEvent(new Event(EVENT));
    }
  });
}

export function writeDeveloperAiSwitch(on: boolean) {
  if (!DEVELOPER_AI) return;
  try {
    if (on) localStorage.setItem(developerAiSwitchKey, "1");
    else localStorage.removeItem(developerAiSwitchKey);
  } catch { /* storage blocked: stays as it was */ }
  syncNative(read());
  window.dispatchEvent(new Event(EVENT));
}

/** Whether AI Connections is shown on this device, and a setter. */
export function useDeveloperAiSwitch(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(read);
  useEffect(() => {
    if (!DEVELOPER_AI) return;
    const update = () => { const next = read(); syncNative(next); setOn(next); };
    update();
    const onStorage = (event: StorageEvent) => { if (!event.key || event.key === developerAiSwitchKey) update(); };
    window.addEventListener(EVENT, update);
    window.addEventListener("storage", onStorage);
    return () => { window.removeEventListener(EVENT, update); window.removeEventListener("storage", onStorage); };
  }, []);
  const set = useCallback((next: boolean) => { writeDeveloperAiSwitch(next); setOn(read()); }, []);
  return [DEVELOPER_AI && on, set];
}

// Per-account, same convention as modulePreferences.ts's preferencesKey: one Mac can have more than one
// signed-in account over time, and an admin's choice for one must never leak as the default for another
// (or for a signed-out/device-only state, which has no switch at all) on the same machine. Sign-out
// clears every account's switch (services/session.ts#clearSession).
//
// `isAdmin` here is a UI-visibility hint only (the cached `account.developmentOperator`). It is NOT the
// authorization boundary: services/ai/ledgerAccess.ts re-verifies the operator against the server and
// reads this switch for the server-confirmed account at every device-AI execution that carries ledger data.
function readLedger(isAdmin: boolean, ownerKey: string | null): boolean {
  if (!DEVELOPER_AI || !isAdmin || !ownerKey) return false;
  try { return localStorage.getItem(developerAiLedgerKeyFor(ownerKey)) === "1"; } catch { return false; }
}

/** AI Insight 2.0 §5: writes the Developer AI Ledger Access preference for one account. A no-op unless
 * `isAdmin` is true and there is a signed-in account; a value written any other way (devtools) is still
 * refused at execution unless the server confirms this account is a Development operator. */
export function writeDeveloperAiLedgerSwitch(isAdmin: boolean, ownerKey: string | null, on: boolean) {
  if (!DEVELOPER_AI || !isAdmin || !ownerKey) return;
  try {
    if (on) localStorage.setItem(developerAiLedgerKeyFor(ownerKey), "1");
    else localStorage.removeItem(developerAiLedgerKeyFor(ownerKey));
  } catch { /* storage blocked: stays as it was */ }
  window.dispatchEvent(new Event(developerAiLedgerEvent));
}

/** Whether the Developer AI Ledger Access panel may be shown on this device for this signed-in account,
 * and a setter. Always false for a non-admin, a signed-out state or a non-Dev build; persisted in this
 * device's localStorage only, keyed per account (never synced to the server, never seen by Web or Stable). */
export function useDeveloperAiLedgerSwitch(isAdmin: boolean, ownerKey: string | null): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(() => readLedger(isAdmin, ownerKey));
  useEffect(() => {
    if (!DEVELOPER_AI) return;
    const update = () => setOn(readLedger(isAdmin, ownerKey));
    update();
    const onStorage = (event: StorageEvent) => { if (!event.key || (ownerKey && event.key === developerAiLedgerKeyFor(ownerKey))) update(); };
    window.addEventListener(developerAiLedgerEvent, update);
    window.addEventListener(SESSION_EVENT, update);
    window.addEventListener("storage", onStorage);
    return () => { window.removeEventListener(developerAiLedgerEvent, update); window.removeEventListener(SESSION_EVENT, update); window.removeEventListener("storage", onStorage); };
  }, [isAdmin, ownerKey]);
  const set = useCallback((next: boolean) => { writeDeveloperAiLedgerSwitch(isAdmin, ownerKey, next); setOn(readLedger(isAdmin, ownerKey)); }, [isAdmin, ownerKey]);
  return [DEVELOPER_AI && isAdmin && Boolean(ownerKey) && on, set];
}
