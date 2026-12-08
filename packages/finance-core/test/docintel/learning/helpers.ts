import type { CorrectionEvent, CorrectionKind } from "../../../src/docintel/learning/types";

let counter = 0;
export function ev(userId: string, signature: string, kind: CorrectionKind, value: string, extra: Partial<CorrectionEvent> = {}): CorrectionEvent {
  counter += 1;
  return { id: `e${counter}`, userId, signature, kind, value, previous: null, source: "user_corrected", at: `2026-01-${String((counter % 28) + 1).padStart(2, "0")}T00:00:00Z`, ...extra };
}
