// The Dev app's device-local AI Connections switch (contract.ts developerAiSwitchKey). Saved in this
// device's localStorage only and never sent to the server. Always off in public builds: DEVELOPER_AI is
// replaced at build time, so there the hook is a constant `false`.
import { useCallback, useEffect, useState } from "react";
import { DEVELOPER_AI, developerAiSwitchKey } from "../../services/ai/contract";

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
