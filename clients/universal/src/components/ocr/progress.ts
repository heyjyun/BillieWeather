// One recognition's progress, folded from RecognitionEvents. Only real numbers: a page count when
// the reader knows it, never an invented percentage.
import type { RecognitionEvent } from "../../services/ocr/readLocalDocument";

export interface RecognitionProgress {
  stage: "reading" | "identifying" | "preparing";
  page: number | null;
  total: number | null;
  /** The OCR layer switched to another method at least once. */
  fallback: boolean;
  /** For the diagnostics disclosure only. */
  engine: string | null;
}

export const START: RecognitionProgress = { stage: "reading", page: null, total: null, fallback: false, engine: null };

export function advance(state: RecognitionProgress, event: RecognitionEvent): RecognitionProgress {
  switch (event.type) {
    case "stage": return { ...state, stage: event.stage };
    case "page": return Number.isInteger(event.page) && Number.isInteger(event.total) && event.page >= 1 && event.page <= event.total ? { ...state, page: event.page, total: event.total } : state;
    case "fallback": return { ...state, fallback: true };
    case "engine": return { ...state, engine: event.version ? `${event.id} ${event.version}` : event.id };
  }
}
