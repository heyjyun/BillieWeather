// The Dev app's device-local AI Connections switch (contract.ts developerAiSwitchKey). Saved in this
// device's localStorage only and never sent to the server. Always off in public builds: DEVELOPER_AI is
// replaced at build time, so there the hook is a constant `false`.
import { useCallback, useEffect, useState } from "react";
import { DEVELOPER_AI, developerAiLedgerSwitchKey, developerAiSwitchKey } from "../../services/ai/contract";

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

const LEDGER_EVENT = "billie:ai-ledger";
// Per-account, same convention as modulePreferences.ts's preferencesKey: one Mac can have more than one
// signed-in account over time, and an admin's choice for one must never leak as the default for another
// (or for a signed-out/device-only state) on the same machine.
const ledgerKeyFor = (ownerKey: string | null) => `${developerAiLedgerSwitchKey}:${ownerKey ?? "device"}`;

function readLedger(isAdmin: boolean, ownerKey: string | null): boolean {
  if (!DEVELOPER_AI || !isAdmin) return false;
  try { return localStorage.getItem(ledgerKeyFor(ownerKey)) === "1"; } catch { return false; }
}

/** AI Insight 2.0 §5: writes the Developer AI Ledger Access preference. A no-op unless `isAdmin` is
 * true — the caller must pass the server-verified `account.developmentOperator` flag, never a
 * client-only guess, so a non-admin flipping this in devtools still persists nothing. */
export function writeDeveloperAiLedgerSwitch(isAdmin: boolean, ownerKey: string | null, on: boolean) {
  if (!DEVELOPER_AI || !isAdmin) return;
  try {
    if (on) localStorage.setItem(ledgerKeyFor(ownerKey), "1");
    else localStorage.removeItem(ledgerKeyFor(ownerKey));
  } catch { /* storage blocked: stays as it was */ }
  window.dispatchEvent(new Event(LEDGER_EVENT));
}

/** Whether the Developer AI Ledger Access panel may run on this device for this signed-in account, and
 * a setter. Always false for a non-admin or a non-Dev build; persisted in this device's localStorage
 * only, keyed per account (never synced to the server, never seen by Web or Stable). */
export function useDeveloperAiLedgerSwitch(isAdmin: boolean, ownerKey: string | null): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(() => readLedger(isAdmin, ownerKey));
  useEffect(() => {
    if (!DEVELOPER_AI) return;
    const update = () => setOn(readLedger(isAdmin, ownerKey));
    update();
    const onStorage = (event: StorageEvent) => { if (!event.key || event.key === ledgerKeyFor(ownerKey)) update(); };
    window.addEventListener(LEDGER_EVENT, update);
    window.addEventListener("storage", onStorage);
    return () => { window.removeEventListener(LEDGER_EVENT, update); window.removeEventListener("storage", onStorage); };
  }, [isAdmin, ownerKey]);
  const set = useCallback((next: boolean) => { writeDeveloperAiLedgerSwitch(isAdmin, ownerKey, next); setOn(readLedger(isAdmin, ownerKey)); }, [isAdmin, ownerKey]);
  return [DEVELOPER_AI && isAdmin && on, set];
}
