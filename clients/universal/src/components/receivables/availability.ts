import { useCallback, useEffect, useState } from "react";
import { fetchReceivables, type ReceivablesAnalysis } from "./api";

export interface ReceivablesAnalysisState {
  data: ReceivablesAnalysis | null;
  /** Re-fetches the analysis — call after any write action (payment, match decision, promise, hold,
   * feedback) so the view never drifts from what the server actually recorded. */
  refresh: () => void;
}

export function useReceivablesAnalysis(token: string | null): ReceivablesAnalysisState {
  const [loaded, setLoaded] = useState<{ token: string; data: ReceivablesAnalysis } | null>(null);
  const [generation, setGeneration] = useState(0);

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
  }, [token, generation]);

  const refresh = useCallback(() => setGeneration((g) => g + 1), []);
  return { data: loaded?.token === token ? loaded.data : null, refresh };
}
