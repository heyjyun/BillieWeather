// Typed export failures. The UI maps `code` to a translated message; nothing here is shown verbatim.
export type ExportErrorCode =
  | "too_many_transactions" | "too_many_rows" | "too_many_pages" | "unsupported_format" | "unsupported_scope"
  | "unknown_block" | "chart_renderer_missing" | "chart_render_failed" | "font_required" | "font_load_failed" | "timeout" | "invalid_image";

export class ExportError extends Error {
  readonly code: ExportErrorCode;
  readonly params: Record<string, string | number>;
  constructor(code: ExportErrorCode, params: Record<string, string | number> = {}) {
    super(`export:${code}${Object.keys(params).length ? ` ${JSON.stringify(params)}` : ""}`);
    this.name = "ExportError";
    this.code = code;
    this.params = params;
  }
}

/** Bounded export work. Transactions match LIMITS.transactionRows in studio/validate.ts. */
export const EXPORT_LIMITS = {
  transactionRows: 10_000,
  /** Every table row across the whole document. */
  totalRows: 60_000,
  pdfPages: 1_500,
  /** Per injected async call (chart rendering, font loading). */
  callbackMs: 20_000,
  /** Pixel bound for injected chart renders. */
  chartPixels: 4096,
} as const;

export async function withTimeout<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new ExportError("timeout", { what, ms })), ms); });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
