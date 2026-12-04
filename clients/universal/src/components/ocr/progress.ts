// One recognition's progress, folded from RecognitionEvents. Only real numbers: a page count when
// the reader knows it, never an invented percentage.
import type { RecognitionEvent } from "../../services/ocr/readLocalDocument";

export interface RecognitionProgress {
  stage: "reading" | "identifying" | "preparing";
  page: number | null;
  total: number | null;
  /** The OCR layer switched to another on-device method at least once (shown during and after the read). */
  fallback: boolean;
  /** Part of the reading could not be confirmed by a second method: every read value is marked for review. */
  unverified: boolean;
  /** For the diagnostics disclosure only. */
  engine: string | null;
}

export const START: RecognitionProgress = { stage: "reading", page: null, total: null, fallback: false, unverified: false, engine: null };

export function advance(state: RecognitionProgress, event: RecognitionEvent): RecognitionProgress {
  switch (event.type) {
    case "stage": return { ...state, stage: event.stage };
    case "page": return Number.isInteger(event.page) && Number.isInteger(event.total) && event.page >= 1 && event.page <= event.total ? { ...state, page: event.page, total: event.total } : state;
    case "fallback": return state.fallback ? state : { ...state, fallback: true };
    case "warning": return event.code === "unverified_reading" && !state.unverified ? { ...state, unverified: true } : state;
    case "engine": return { ...state, engine: event.version ? `${event.id} ${event.version}` : event.id };
    default: return state;
  }
}
