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

export function writeDeveloperAiSwitch(on: boolean) {
  if (!DEVELOPER_AI) return;
  try {
    if (on) localStorage.setItem(developerAiSwitchKey, "1");
    else localStorage.removeItem(developerAiSwitchKey);
  } catch { /* storage blocked: stays as it was */ }
  window.dispatchEvent(new Event(EVENT));
}

/** Whether AI Connections is shown on this device, and a setter. */
export function useDeveloperAiSwitch(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(read);
  useEffect(() => {
    if (!DEVELOPER_AI) return;
    const update = () => setOn(read());
    const onStorage = (event: StorageEvent) => { if (!event.key || event.key === developerAiSwitchKey) update(); };
    window.addEventListener(EVENT, update);
    window.addEventListener("storage", onStorage);
    return () => { window.removeEventListener(EVENT, update); window.removeEventListener("storage", onStorage); };
  }, []);
  const set = useCallback((next: boolean) => { writeDeveloperAiSwitch(next); setOn(read()); }, []);
  return [DEVELOPER_AI && on, set];
}
