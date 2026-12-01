import { useEffect, useState } from "react";
import { fetchReceivables, type ReceivablesAnalysis } from "./api";

export function useReceivablesAnalysis(token: string | null): ReceivablesAnalysis | null {
  const [loaded, setLoaded] = useState<{ token: string; data: ReceivablesAnalysis } | null>(null);

  useEffect(() => {
    setLoaded(null);
    if (!token) return;

    const controller = new AbortController();
    fetchReceivables(token, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted && data) setLoaded({ token, data });
      })
      .catch(() => { /* The optional report stays hidden when the server is unavailable. */ });
    return () => controller.abort();
  }, [token]);

  return loaded?.token === token ? loaded.data : null;
}
